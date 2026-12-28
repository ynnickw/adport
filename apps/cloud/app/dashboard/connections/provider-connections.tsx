'use client';

import { useConnectionHealth } from './use-connection-health';
import { Button } from '@/components/ui/controls';
import { ActionPopover } from '@/components/ui/action-popover';
import { Notice } from '@/components/ui/feedback';
import { useToast } from '@/components/ui/toast';

import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { accountSelectionPath, pendingSelectionPath } from '@/lib/connections/account-selection-path';
import { useRouter } from 'next/navigation';
import { Fragment, useState } from 'react';
import { Provider, formatDate } from '@/components/ui/ui';
import { providerLabel, providerAccountsPath, providerResourceName, usesAdAccountSlot } from '@/lib/connections/providers';
import { acceptsProviderCredential, type CloudProvider } from '@/lib/types';
import { CredentialConnectButton } from './credential-connect-button';
import { PostHogConnectButton } from './posthog-connect-button';
import { OAuthPopupLink } from '@/components/connections/oauth-popup-link';
import { useConfirm } from '@/components/ui/use-confirm';
import { InfoTooltip } from '@/components/ui/info-tooltip';

const healthDisplay = {
  checking: { label: 'Checking…', tone: 'neutral', detail: 'Checking enabled accounts and sources.' },
  connected: { label: 'Connected', tone: '', detail: 'All enabled accounts or sources passed a read. Write permissions were not checked.' },
  empty: { label: 'No accounts enabled', tone: 'warn', detail: 'Enable an account or source to check access.' },
  limited: { label: 'Limited permissions', tone: 'warn', detail: 'The platform denied a read. Check account permissions and app access.' },
  reconnect: { label: 'Reconnect needed', tone: 'critical', detail: 'The platform rejected the saved sign-in. Reconnect to restore access.' },
  rate_limit: { label: 'Rate limited', tone: 'warn', detail: 'The platform has limited requests. Wait before checking again.' },
  temporary: { label: 'Temporarily unavailable', tone: 'warn', detail: 'The platform timed out or could not respond. Try again later.' },
  partial: { label: 'Partly checked', tone: 'neutral', detail: 'Only some enabled accounts were checked. Checks rotate hourly for large connections.' },
  unknown: { label: 'Check unavailable', tone: 'neutral', detail: 'The check could not finish. Check again in a moment.' },
};

export interface ConnectionView {
  provider: string;
  status: 'connected' | 'error' | 'revoked';
  externalLabel: string | null;
  assistantCount?: number;
  accountCounts?: { enabled: number; total: number };
  lastError: string | null;
  connectedAt: string;
  lastAccountRead?: string | null;
  lastVerifiedAt: string | null;
  accountSelectionId?: string | null;
  pendingReconnectId?: string | null;
  accountSelectionUnavailable?: boolean;
  dataManagerEnabled?: boolean;
  redditConversionsEnabled?: boolean;
  pinManagementEnabled?: boolean;
  secretPinsEnabled?: boolean;
  catalogManagementEnabled?: boolean;
}

export interface OAuthProviderView {
  id: CloudProvider;
  available: boolean;
}

export function ProviderConnections({ organizationId, projectName, canManage, connections, oauthProviders, returnTo, variant = 'settings' }: {
  organizationId: string;
  projectName: string;
  canManage: boolean;
  connections: ConnectionView[];
  oauthProviders: OAuthProviderView[];
  returnTo?: string;
  variant?: 'settings' | 'onboarding' | 'chooser';
}) {
  const router = useRouter();
  const [confirm, confirmationDialog] = useConfirm();
  const [busy, setBusy] = useState<string>();
  const [notice, setNotice] = useState<{ message: string; error?: boolean }>();
  const toast = useToast();
  const settings = variant === 'settings';
  const chooser = variant === 'chooser';
  const byProvider = new Map(connections.map(connection => [connection.provider, connection]));
  const needsAttention = (connection?: ConnectionView) => Boolean(connection && (connection.status !== 'connected' || connection.accountSelectionId));
  const sourcesOnly = oauthProviders.every(provider => !usesAdAccountSlot(provider.id));
  const revision = settings ? connections.filter(c => !needsAttention(c)).map(c => c.provider + c.connectedAt + JSON.stringify(c.accountCounts)).join(',') : '';
  const { health, retry, lastRead } = useConnectionHealth(organizationId, sourcesOnly ? 'analytics' : 'advertising', revision);
  const visibleProviders = oauthProviders.filter(provider => provider.available || find(provider.id))
    .sort((a, b) => Number(!usesAdAccountSlot(a.id)) - Number(!usesAdAccountSlot(b.id)) || connectionRank(a.id) - connectionRank(b.id));

  function find(provider: string): ConnectionView | undefined {
    return byProvider.get(provider);
  }

  function connectionRank(provider: string): number {
    const connection = find(provider);
    if (!connection) return 4;
    if (needsAttention(connection)) return 0;
    if (!settings) return 1;
    const state = health(provider);
    if (state === 'reconnect') return 0;
    if (state === 'limited' || state === 'empty') return 1;
    if (state === 'temporary' || state === 'rate_limit' || state === 'unknown' || state === 'retrying') return 2;
    return 3;
  }

  async function disconnect(provider: string, label: string) {
    const prompt = `Remove ${label} and its accounts from this project? Adport and connected assistants will lose access. ${usesAdAccountSlot(provider) ? 'Your campaigns keep running. ' : ''}You can reconnect later.`;
    if (!await confirm({ title: `Disconnect ${label}?`, description: prompt, confirmLabel: 'Disconnect' })) return;
    setBusy(provider);
    setNotice(undefined);
    try {
      const response = await fetch(`/api/connections/${provider}?organization_id=${organizationId}`, { method: 'DELETE' });
      const result = await response.json().catch(() => ({})) as { error?: string; providerRevocationRequired?: boolean; sharedLogin?: boolean };
      if (!response.ok) {
        setNotice({ message: result.error ?? `Unable to disconnect ${label}. Please retry.`, error: true });
      } else {
        if (result.sharedLogin) setNotice({ message: `${label} removed from this project. ${label} still allows Adport, because another connection may use the same login. If none does, remove Adport in your ${label} account settings.` });
        else if (result.providerRevocationRequired) setNotice({ message: `${label} removed. Revoke Adport's access in your ${label} account settings as well.` });
        else toast(`${label} disconnected.`);
        router.refresh();
      }
    } catch {
      setNotice({ message: 'Could not disconnect. Check your connection and try again.', error: true });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <section aria-label="Provider connections" className={variant === 'onboarding' ? 'onboarding-platforms' : chooser ? 'provider-chooser' : 'provider-settings'}>
      {confirmationDialog}
      {settings ? <p className="inline-note">Managing connections for <strong>{projectName}</strong></p> : null}
      {!canManage ? <p className="inline-note">Owners and admins manage connections.</p> : null}
      {settings && visibleProviders.some(p => health(p.id) === 'reconnect') ? <Notice tone="error">
        Reconnect {visibleProviders.filter(p => health(p.id) === 'reconnect').map(p => providerLabel(p.id)).join(', ')} for {projectName} to restore reads.
      </Notice> : null}
      {notice ? <Notice tone={notice.error ? 'error' : 'info'}>{notice.message}</Notice> : null}
      {!visibleProviders.length ? <div className="card"><div className="empty"><h2>Platform connections are temporarily unavailable</h2><p>{canManage ? 'You can finish setup now and connect your accounts later. Contact support if this continues.' : 'Ask your organization owner or an admin to connect an ad platform.'}</p></div></div> : <>
      <div className="connection-list">
      {visibleProviders.length ? <div className="connection-list-heading" aria-hidden="true"><span>Platform</span><span>Status</span><span>{sourcesOnly ? 'Sources' : 'Accounts'}</span><span>Actions</span></div> : null}
      <ul className="connection-rows" role="list">
      {visibleProviders.map((provider, index) => {
        const connection = find(provider.id);
        const platform = providerLabel(provider.id);
        const resources = providerResourceName(provider.id);
        const ready = Boolean(connection && !needsAttention(connection));
        const check = ready && settings ? health(provider.id) : undefined;
        const verified = lastRead(provider.id) ?? (connection?.lastAccountRead ? Date.parse(connection.lastAccountRead) : undefined);
        const healthy = ready && check !== 'reconnect';
        const retryable = check === 'temporary' || check === 'unknown' || check === 'retrying';
        const live = check && healthDisplay[check === 'retrying' ? 'checking' : check];
        const counts = settings && ready && connection?.accountCounts;
        const pendingId = connection?.accountSelectionId ?? (!settings ? connection?.pendingReconnectId : undefined);
        const resumeHref = connection?.status === 'connected' && pendingId && !connection.accountSelectionUnavailable
          ? returnTo?.split('?')[0] === '/onboarding' ? accountSelectionPath(pendingId, returnTo)
            : pendingSelectionPath(pendingId, provider.id) : undefined;
        const startHref = `/api/oauth/${provider.id}/start?organization_id=${organizationId}${provider.id === 'google' && connection?.dataManagerEnabled ? '&data_manager=1' : ''}${provider.id === 'reddit' && connection?.redditConversionsEnabled ? '&conversions=1' : ''}${provider.id === 'pinterest' ? `${connection?.secretPinsEnabled ? '&secret_pins=1' : connection?.pinManagementEnabled ? '&pin_management=1' : ''}${connection?.catalogManagementEnabled ? '&catalog_management=1' : ''}` : ''}`;
        const reconnectLabel = connection?.status === 'connected' && connection.accountSelectionUnavailable ? 'Restart selection' : 'Reconnect';
        const addLabel = provider.id === 'openai' ? 'Change account' : `Add ${resources}`;
        const actionLabel = check === 'limited' ? 'Review permissions' : healthy ? addLabel : connection ? reconnectLabel : 'Connect';
        const returnQuery = '&return_to=' + encodeURIComponent(returnTo ?? (settings ? '/dashboard/connections' : providerAccountsPath(provider.id)));
        const authorizationHref = startHref + returnQuery;
        const connect = canManage && provider.available ? provider.id === 'posthog'
          ? <PostHogConnectButton organizationId={organizationId} actionLabel={actionLabel} connected={Boolean(connection)} returnTo={returnTo ?? (settings ? '/dashboard/connections' : providerAccountsPath(provider.id))} />
          : acceptsProviderCredential(provider.id)
          ? <CredentialConnectButton organizationId={organizationId} provider={provider.id} actionLabel={actionLabel} connected={Boolean(connection)} returnTo={returnTo} />
          : connection
            ? <a className="button secondary" aria-label={actionLabel === 'Reconnect' ? `Reconnect ${platform}` : `${actionLabel} for ${platform}`} href={authorizationHref}
              onClick={actionLabel !== 'Reconnect' ? undefined : async event => {
                event.preventDefault();
                if (await confirm({ title: `Reconnect ${platform} for ${projectName}?`,
                  description: 'Choose the login that should provide access to this project.', confirmLabel: actionLabel })) {
                  window.location.assign(authorizationHref);
                }
              }}>{actionLabel}</a>
            : <OAuthPopupLink platform={platform} resourceProvider={provider.id} projectName={projectName} className="button secondary" label={`Connect ${platform}`} href={authorizationHref}>Connect</OAuthPopupLink> : null;
        const mainAction = !canManage ? null : resumeHref
          ? <Link className="button" href={resumeHref}>{connection?.pendingReconnectId ? 'Continue setup' : `Choose ${resources}`}</Link>
          : healthy && settings && check !== 'limited' ? <Link className="button secondary" href={providerAccountsPath(provider.id)}>View {resources}</Link> : connect;
        return (
          <Fragment key={provider.id}>
          {visibleProviders.some(item => !usesAdAccountSlot(item.id)) && visibleProviders.some(item => usesAdAccountSlot(item.id))
            && (index === 0 || usesAdAccountSlot(visibleProviders[index - 1]!.id) !== usesAdAccountSlot(provider.id))
            ? <li className="connection-category-heading"><h3>{usesAdAccountSlot(provider.id) ? 'Ad platforms' : 'Analytics & tracking'}</h3></li> : null}
          <li className="connection-row" data-connected={Boolean(connection)} id={'platform-' + provider.id} key={provider.id} aria-label={providerLabel(provider.id)}>
            <Provider name={provider.id} />
            <div className="connection-status">
              <span className={`status ${live?.tone ?? (connection?.status === 'error' ? 'critical' : connection ? ready ? '' : 'warn' : 'neutral')}`}>
                {check === 'empty' && sourcesOnly ? 'No sources enabled' : live?.label ?? (resumeHref ? 'Selection pending' : ready ? 'Connected'
                  : connection?.accountSelectionUnavailable && connection.status === 'connected' ? 'Selection expired or unavailable'
                  : connection ? 'Reconnect needed' : 'Not connected')}
              </span>
              {connection && settings ? <InfoTooltip label={'Connection details for ' + platform}>
                {verified ? 'Last successful account read on ' + new Date(verified).toLocaleString() + '. ' : null}
                {live?.detail ?? 'Connected on ' + formatDate(connection.connectedAt) + '.'}
              </InfoTooltip> : null}
            </div>
            <div className="connection-accounts">
              {counts ? `${counts.enabled} of ${counts.total} enabled` : healthy ? accountSummary(provider.id, connection?.externalLabel ?? null) : null}
              {settings && connection?.assistantCount !== undefined ? <small>
                <Link href="/dashboard/agents#connected-assistants" aria-label={`Manage assistant access for ${platform}`}>
                  {connection.assistantCount ? `Selected in ${connection.assistantCount} assistant${connection.assistantCount === 1 ? '' : 's'}` : 'No assistant selected'}
                </Link>
              </small> : null}
            </div>
            <div className="connection-actions">
            {retryable && !canManage ? <Link className="button secondary" href={providerAccountsPath(provider.id)}>View {resources}</Link> : null}
            {retryable ? <Button type="button" className="button secondary" aria-label={`Check again for ${platform}`}
              pending={check === 'retrying'} pendingLabel="Checking" onClick={() => void retry(provider.id)}>Check again</Button>
              : canManage ? mainAction : healthy ? <Link className="button secondary" href={providerAccountsPath(provider.id)}>View {resources}</Link> : null}
            {canManage && connection && settings ? <ActionPopover label={`Manage ${platform}`} triggerLabel="Manage" panelClassName="row-action-panel">
              {close => <>
                  {retryable ? <Link className="button secondary" href={providerAccountsPath(provider.id)}>View {resources}</Link> : null}
                  {ready && connection.pendingReconnectId ? <Link className="button secondary" href={pendingSelectionPath(connection.pendingReconnectId, provider.id)}>Finish reconnecting</Link> : null}
                  {healthy && check !== 'limited' ? connect : null}
                  {provider.id === 'google' && provider.available && connection?.status === 'connected' && !connection.accountSelectionId && !connection.dataManagerEnabled && variant === 'settings' ? <OAuthPopupLink platform={platform} projectName={projectName} className="button secondary" label="Authorize Google conversion imports and customer lists with additional Data Manager permission" href={`${startHref}&data_manager=1${returnQuery}`}>Enable conversions and customer lists</OAuthPopupLink> : null}
                  {provider.id === 'reddit' && provider.available && connection?.status === 'connected' && !connection.accountSelectionId && !connection.redditConversionsEnabled && variant === 'settings' ? <OAuthPopupLink platform={platform} projectName={projectName} className="button secondary" label="Authorize Reddit conversion events with the additional adsconversions permission" href={`${startHref}&conversions=1${returnQuery}`}>Enable conversion events</OAuthPopupLink> : null}
                  {provider.id === 'pinterest' && provider.available && connection && !connection.accountSelectionId && !connection.pinManagementEnabled && !connection.secretPinsEnabled && variant === 'settings' ? <OAuthPopupLink platform={platform} projectName={projectName} className="button secondary" label="Authorize Pinterest public board, Pin and media management with additional permissions" href={`${startHref}&pin_management=1${returnQuery}`}>Enable Pin management</OAuthPopupLink> : null}
                  {provider.id === 'pinterest' && provider.available && connection?.pinManagementEnabled && !connection.accountSelectionId && !connection.secretPinsEnabled && variant === 'settings' ? <OAuthPopupLink platform={platform} projectName={projectName} className="button secondary" label="Authorize Pinterest secret board and Pin management with four additional private-content permissions" href={`${startHref}&secret_pins=1${returnQuery}`}>Enable secret Pin management</OAuthPopupLink> : null}
                  {provider.id === 'pinterest' && provider.available && connection?.status === 'connected' && !connection.accountSelectionId && !connection.catalogManagementEnabled && variant === 'settings' ? <OAuthPopupLink platform={platform} projectName={projectName} className="button secondary" label="Authorize Pinterest catalogs and feeds with two additional catalog permissions" href={`${startHref}&catalog_management=1${returnQuery}`}>Enable catalogs</OAuthPopupLink> : null}
                  <Button className="button secondary small" aria-label={`Disconnect ${platform}`} type="button" pending={busy === provider.id} pendingLabel="Disconnecting…" onClick={() => { close(); void disconnect(provider.id, shortLabel(provider.id)); }}>Disconnect</Button>
              </>}
            </ActionPopover> : null}
            </div>
            {!provider.available && !resumeHref && !connection?.accountSelectionUnavailable ? <p className="connection-feedback inline-note">New authorization is unavailable. Contact support for help.</p> : null}
            {connection?.status === 'error' && !chooser ? <Notice tone="error" className="connection-feedback">{connection.lastError ?? 'Verification failed. Reconnect to retry.'}</Notice> : null}
            {connection?.accountSelectionUnavailable && !provider.available ? <Notice tone="error" className="connection-feedback">This platform connection needs to be restarted, but new authorization is currently unavailable. Contact support.</Notice> : null}
          </li></Fragment>
        );
      })}
      </ul>
      </div>
      </>}
    </section>
  );
}

function accountSummary(provider: string, label: string | null): string {
  const count = label?.match(/^(\d+) (?:accessible|added) .+ account\(s\)$/)?.[1];
  return count ? `${count} ${providerResourceName(provider, Number(count))}` : label ?? '';
}

function shortLabel(provider: string): string {
  return { gravity: 'Gravity', ebay: 'eBay', matomo: 'Matomo', posthog: 'PostHog', ga4: 'Google Analytics 4', gsc: 'Google Search Console', gtm: 'Google Tag Manager', google: 'Google Ads', meta: 'Meta', tiktok: 'TikTok', microsoft: 'Microsoft', reddit: 'Reddit', apple: 'Apple Ads', snapchat: 'Snapchat', spotify: 'Spotify', pinterest: 'Pinterest', linkedin: 'LinkedIn', x: 'X Ads' }[provider] ?? provider;
}
