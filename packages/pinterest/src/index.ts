import { resolveOAuthCredentials, type CredentialStore, type ProviderModule } from '@adport/core';
import { PinterestAdsClient, type PinterestCredentials } from './client.js';
import { PinterestAdsProvider } from './provider.js';
import { pinterestTools } from './tools.js';
export { PinterestAdsClient, PINTEREST_API_BASE, PINTEREST_TOKEN_URL, PINTEREST_ADS_SCOPES, PINTEREST_PIN_SCOPES, PINTEREST_SECRET_PIN_SCOPES, PINTEREST_CATALOG_SCOPES, pinterestAuthorizationScopes, buildPinterestAuthUrl, exchangePinterestCode, type PinterestCredentials, type PinterestAuthorizationOptions } from './client.js';
export { PinterestAdsProvider } from './provider.js';
export { pinterestTools } from './tools.js';
export { accountSchema, campaignSchema } from './schemas.js';

export function resolvePinterestCredentials(store: CredentialStore): Promise<PinterestCredentials | undefined> {
  return resolveOAuthCredentials('pinterest', store);
}
export async function createPinterestModule(store: CredentialStore): Promise<ProviderModule | undefined> {
  const credentials = await resolvePinterestCredentials(store);
  if (!credentials) return undefined;
  const provider = new PinterestAdsProvider(new PinterestAdsClient(credentials));
  return { provider, tools: pinterestTools(provider) };
}
