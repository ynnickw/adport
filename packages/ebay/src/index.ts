import type { CredentialStore, ProviderModule } from '@adport/core';
import { EbayClient, ebayEnvironment, type EbayCredentials } from './client.js';
import { EbayProvider } from './provider.js';
import { ebayTools } from './tools.js';
export {
  EbayClient, EBAY_APPLICATION_SCOPE, EBAY_CONSENT_SCOPES, EBAY_HOSTS, EBAY_IDENTITY_SCOPE, EBAY_SCOPES, buildEbayAuthUrl, exchangeEbayCode,
  ebayEnvironment, getEbayUserId, requestEbayApplicationToken, type EbayApplication, type EbayCredentials, type EbayEnvironment } from './client.js';
export { EbayProvider, type EligibilityEntry } from './provider.js';
export { ebayTools } from './tools.js';
export { EBAY_MARKETPLACES, campaignSchema, type EbayCampaign, type EbayMarketplace } from './schemas.js';

export interface EbayConnection extends EbayCredentials { marketplaces?: string[] }

const list = (value: string | undefined) => value?.split(',').map(entry => entry.trim()).filter(Boolean);

export function ebayConnectionFromData(data: Record<string, string | undefined> | undefined): EbayConnection | undefined {
  const clientId = data?.client_id?.trim(), clientSecret = data?.client_secret?.trim(), refreshToken = data?.refresh_token?.trim();
  if (!clientId || !clientSecret || !refreshToken) return undefined;
  const marketplaces = list(data?.marketplaces);
  return { clientId, clientSecret, refreshToken, environment: ebayEnvironment(data?.environment), ...(marketplaces?.length ? { marketplaces } : {}) };
}
export function ebayEnvironmentData(): Record<string, string | undefined> {
  return {
    client_id: process.env.EBAY_CLIENT_ID, client_secret: process.env.EBAY_CLIENT_SECRET, refresh_token: process.env.EBAY_REFRESH_TOKEN,
    environment: process.env.EBAY_ENVIRONMENT, marketplaces: process.env.EBAY_MARKETPLACE_IDS, ru_name: process.env.EBAY_RU_NAME,
  };
}
export async function resolveEbayConnection(store: CredentialStore): Promise<EbayConnection | undefined> {
  return ebayConnectionFromData((await store.get('ebay'))?.data) ?? ebayConnectionFromData(ebayEnvironmentData());
}
export async function createEbayModule(store: CredentialStore): Promise<ProviderModule | undefined> {
  const connection = await resolveEbayConnection(store);
  if (!connection) return undefined;
  const provider = new EbayProvider(new EbayClient(connection), connection.marketplaces);
  return { provider, tools: ebayTools(provider) };
}
