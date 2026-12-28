import { gscTools, resolveOAuthCredentials, type CredentialStore, type ProviderModule } from '@adport/core';
import { AnalyticsClient } from './client.js';
import { Ga4Provider, SearchConsoleProvider } from './provider.js';
export { AnalyticsClient, type AnalyticsCredentials } from './client.js';
export { Ga4Provider, SearchConsoleProvider } from './provider.js';
export { gscTools, GA4_SCOPES, GSC_SCOPES } from '@adport/core';

export async function createGa4Module(store: CredentialStore): Promise<ProviderModule | undefined> {
  const value = await resolveOAuthCredentials('ga4', store); if (!value) return undefined;
  const provider = new Ga4Provider(new AnalyticsClient(value)); return { provider, tools: [] };
}
export async function createGscModule(store: CredentialStore): Promise<ProviderModule | undefined> {
  const value = await resolveOAuthCredentials('gsc', store); if (!value) return undefined;
  const provider = new SearchConsoleProvider(new AnalyticsClient(value)); return { provider, tools: gscTools(provider) };
}
