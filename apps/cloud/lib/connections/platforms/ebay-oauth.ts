import 'server-only';
import { EBAY_CONSENT_SCOPES, buildEbayAuthUrl, exchangeEbayCode, getEbayUserId, type EbayApplication } from '@adport/provider-ebay';
import { ebayUserDigest } from './ebay-account-deletion';
import { env } from '@/lib/env';
import type { OAuthAdapter } from '../provider-oauth';

/** The Adport-owned eBay keyset; tenants store only their seller grant. */
export function ebayCloudApp(): EbayApplication & { ruName: string } {
  const value = env();
  if (!value.EBAY_CLIENT_ID || !value.EBAY_CLIENT_SECRET || !value.EBAY_RU_NAME) throw new Error('eBay application credentials are not configured.');
  return { clientId: value.EBAY_CLIENT_ID, clientSecret: value.EBAY_CLIENT_SECRET, ruName: value.EBAY_RU_NAME, environment: value.EBAY_ENVIRONMENT };
}

function appForConsent() {
  if (!ebayOAuth.configured()) throw new Error('eBay cloud OAuth is not enabled for this deployment.');
  return ebayCloudApp();
}

// eBay's redirect_uri is the RuName; its Auth Accepted URL must be <ADPORT_CLOUD_BASE_URL>/api/oauth/ebay/callback,
// where the shared callback consumes the state and the `code` parameter.
export const ebayOAuth: OAuthAdapter<'ebay'> = {
  provider: 'ebay', flowLabel: 'eBay seller OAuth (authorization code grant)', scopes: [...EBAY_CONSENT_SCOPES],
  pkce: false, codeParam: 'code', manualRevocationUrl: 'https://accountsettings.ebay.com/',
  configured: () => {
    const value = env();
    return value.EBAY_OAUTH_ENABLED === 'true' && Boolean(value.EBAY_CLIENT_ID && value.EBAY_CLIENT_SECRET && value.EBAY_RU_NAME);
  },
  authorizationUrl({ state }) {
    const app = appForConsent();
    return buildEbayAuthUrl({ clientId: app.clientId, ruName: app.ruName, state, environment: app.environment });
  },
  async exchange({ code }) {
    const app = appForConsent();
    const { accessToken, ...grant } = await exchangeEbayCode({ ...app, code });
    // Without the seller's eBay user ID a marketplace account deletion notice could not find this grant, so fail closed.
    const userId = await getEbayUserId({ accessToken, environment: app.environment });
    return { ...grant, userDigest: ebayUserDigest(userId) };
  },
  // eBay documents no token revocation endpoint; sellers revoke third-party access in their eBay account settings.
  async revoke() { return false; },
};
