import { resolveOAuthCredentials, type CredentialStore, type ProviderModule } from '@adport/core';
import { SnapchatAdsClient, type SnapchatCredentials } from './client.js';
import { SnapchatAdsProvider } from './provider.js';
import { snapchatTools } from './tools.js';
export { SnapchatAdsClient, SNAPCHAT_API_BASE, SNAPCHAT_TOKEN_URL, SNAPCHAT_SCOPES, buildSnapchatAuthUrl, exchangeSnapchatCode, type SnapchatCredentials } from './client.js';
export { SnapchatAdsProvider, accountMidnight } from './provider.js';
export { snapchatTools } from './tools.js';
export { accountSchema, campaignSchema, organizationSchema, statSchema, type SnapchatCampaign } from './schemas.js';

export function resolveSnapchatCredentials(store: CredentialStore): Promise<SnapchatCredentials | undefined> {
  return resolveOAuthCredentials('snapchat', store);
}

export async function createSnapchatModule(store: CredentialStore): Promise<ProviderModule | undefined> {
  const credentials = await resolveSnapchatCredentials(store);
  if (!credentials) return undefined;
  const provider = new SnapchatAdsProvider(new SnapchatAdsClient(credentials));
  return { provider, tools: snapchatTools(provider) };
}
