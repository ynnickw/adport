import 'server-only';
import { EBAY_SCOPES, buildEbayAuthUrl, exchangeEbayCode, type EbayApplication } from '@adport/provider-ebay';
import { env } from '@/lib/env';
import type { OAuthAdapter } from './provider-oauth';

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
  provider: 'ebay', flowLabel: 'eBay seller OAuth (authorization code grant)', scopes: [...EBAY_SCOPES],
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
    return exchangeEbayCode({ ...appForConsent(), code });
  },
  // eBay documents no token revocation endpoint; sellers revoke third-party access in their eBay account settings.
  async revoke() { return false; },
};
