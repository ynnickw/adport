import { captureProductEvent } from '@/lib/product-analytics/product-analytics';
import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { sessionPrincipal } from '@/lib/auth/principal';
import { matomoRedirectUri } from '@/lib/connections/platforms/matomo-oauth';
import { oauthAdapter } from '@/lib/connections/provider-oauth';
import { providerAllowedForOrganization } from '@/lib/connections/provider-rollout';
import { shareAppleGrant } from '@/lib/connections/platforms/apple-shared-login';
import { connectionFailedCode, verificationFailedCode } from '@/lib/connections/connection-error';
import { describeProviderError } from '@/lib/connections/provider-errors';
import {
  consumeOAuthTransaction,
  recordAudit,
} from '@/lib/repository';
import { discoverProviderAccounts } from '@/lib/runtime/runtime';
import { getConnectionRevision, stageAccountSelection } from '@/lib/connections/account-selection';
import { isOAuthProvider, type OAuthProvider, type StoredAppleCredential } from '@/lib/types';
import { providerLabel } from '@/lib/connections/providers';
import { env } from '@/lib/env';
import { popupReturnPath, unwrapPopupReturnPath } from '@/lib/connections/oauth-popup';

/** Redirect within the configured public origin, never the inbound Host header. */
function back(_request: Request, path: string, query: Record<string, string>, popupId?: string): NextResponse {
  const url = new URL(path, env().ADPORT_CLOUD_BASE_URL);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return NextResponse.redirect(popupId ? new URL(popupReturnPath(popupId, `${url.pathname}${url.search}`), env().ADPORT_CLOUD_BASE_URL) : url);
}

/**
 * Complete the hosted OAuth flow: validate the one-time state, exchange the
 * code, verify account discovery, then stage the encrypted grant and picker.
 */
export async function GET(request: Request, { params }: RouteContext<'/api/oauth/[provider]/callback'>) {
  const { provider: raw } = await params;
  if (!isOAuthProvider(raw)) return back(request, '/dashboard/connections', { error: 'unknown_provider' });
  const provider: OAuthProvider = raw;
  const adapter = oauthAdapter(provider);
  const label = providerLabel(provider);
  const url = new URL(request.url);
  let returnPath = '/dashboard/connections';
  let analyticsPrincipal: Awaited<ReturnType<typeof sessionPrincipal>> | undefined;
  let popupId: string | undefined;
  try {
    const stateParam = adapter.stateParam ?? 'state';
    const code = url.searchParams.get(adapter.codeParam);
    const state = url.searchParams.get(stateParam) ?? (provider === 'x' ? url.searchParams.get('denied') : null);
    const oauthError = url.searchParams.get('error') ?? url.searchParams.get('error_description') ?? (provider === 'x' ? url.searchParams.get('denied') : null);
    if ((!code && !oauthError) || !state) throw new Error(`${label} OAuth callback is missing code or state.`);
    if (url.searchParams.getAll(adapter.codeParam).length > 1 || url.searchParams.getAll(stateParam).length > 1 || url.searchParams.getAll('denied').length > 1) throw new Error('Ambiguous OAuth callback parameters.');
    const initiatingPrincipal = await sessionPrincipal();
    const transaction = await consumeOAuthTransaction(provider, state, initiatingPrincipal.userId!);
    ({ returnPath, popupId } = unwrapPopupReturnPath(transaction.returnPath));
    // Membership or role may have changed while the user was on the provider's
    // consent screen. Re-authorize against the transaction's organization
    // before storing a grant or constructing its tenant runtime.
    const principal = await sessionPrincipal(transaction.organizationId);
    analyticsPrincipal = principal;
    if (!['owner', 'admin'].includes(principal.role ?? '')) {
      throw new Error('Owner or admin access is required.');
    }
    if (oauthError) throw new Error(`${label} authorization was not completed.`);
    if (!providerAllowedForOrganization(provider, transaction.organizationId)) throw new Error('This provider is not enabled for this organization.');

    if (provider === 'matomo') {
      const instance = transaction.matomoApplication?.url;
      const markers = url.searchParams.getAll('instance');
      if (!instance || markers.length !== 1 || markers[0] !== new URL(matomoRedirectUri(instance)).searchParams.get('instance')) throw new Error('Unexpected Matomo callback instance.');
    }

    // The optional scope is bound to the consumed encrypted transaction, never callback parameters.
    if (provider === 'gravity' && (url.searchParams.getAll('iss').length !== 1 || url.searchParams.get('iss') !== 'https://platform.trygravity.ai')) throw new Error('Unexpected Gravity authorization issuer.');
    const previous = await getConnectionRevision(principal.organizationId, provider);
    const exchangeAdapter = oauthAdapter(provider, { gravityAccess: transaction.gravityAccess, matomoApplication: transaction.matomoApplication, posthogRegion: transaction.posthogRegion, googleDataManager: transaction.googleDataManager === true, redditConversions: transaction.redditConversions === true, pinterestPinManagement: transaction.pinterestPinManagement === true, pinterestSecretPins: transaction.pinterestSecretPins === true, pinterestCatalogManagement: transaction.pinterestCatalogManagement === true });
    const credential = await exchangeAdapter.exchange({ code: code!, verifier: transaction.verifier, state });
    // Apple ended the previous grant with this exchange, so the other projects cannot wait for account discovery.
    if (provider === 'apple') await shareAppleGrant(principal.userId!, credential as StoredAppleCredential);
    const selectionId = randomUUID();
    try {
      const verified = await discoverProviderAccounts(principal, provider, credential);
      await stageAccountSelection({
        principal,
        id: selectionId,
        provider,
        accounts: verified.accounts,
        pages: verified.pages,
        grant: { credential: verified.credential,
          scopes: provider === 'gravity' && 'scopes' in verified.credential ? verified.credential.scopes : exchangeAdapter.scopes },
        previous,
        returnPath,
      });
      captureProductEvent(principal, { event: 'provider_connection_verified', provider });
      await recordAudit(principal, {
        event: 'connected', provider, tool: 'oauth_connect', accountId: '*',
        summary: `Authorized ${label}; account selection required`,
      });
    } catch (error) {
      captureProductEvent(principal, { event: 'provider_connection_failed', provider, stage: 'verification' });
      console.error(JSON.stringify({
        level: 'error',
        message: 'Provider credential verification failed',
        provider,
        error: describeProviderError(error, provider),
      }));
      await recordAudit(principal, {
        event: 'note', provider, tool: 'oauth_verification', accountId: '*',
        summary: `Could not verify and stage the ${label} grant`,
      });
      return back(request, returnPath, { error: verificationFailedCode(provider, error) }, popupId);
    }
    return back(request, '/account-selection', { selection_id: selectionId }, popupId);
  } catch (error) {
    if (analyticsPrincipal) captureProductEvent(analyticsPrincipal, { event: 'provider_connection_failed', provider, stage: 'authorization' });
    console.error(`${provider} OAuth callback failed:`, describeProviderError(error, provider));
    return back(request, returnPath, { error: connectionFailedCode(provider) }, popupId);
  }
}
