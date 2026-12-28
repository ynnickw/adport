import { gtmTools, resolveOAuthCredentials, type CredentialStore, type ProviderModule } from '@adport/core';
import { GtmClient, type GtmCredentials } from './client.js';
import { GtmProvider } from './provider.js';
export { GtmClient, GTM_API_BASE, type GtmCredentials } from './client.js';
export { GtmProvider } from './provider.js';
export { gtmTools, GTM_SCOPES } from '@adport/core';

export function resolveGtmCredentials(store: CredentialStore): Promise<GtmCredentials | undefined> {
  return resolveOAuthCredentials('gtm', store);
}
export async function createGtmModule(store: CredentialStore): Promise<ProviderModule | undefined> {
  const credentials = await resolveGtmCredentials(store);
  if (!credentials) return undefined;
  const provider = new GtmProvider(new GtmClient(credentials));
  return { provider, tools: gtmTools(provider) };
}
