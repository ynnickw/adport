import { normalizePlausibleUrl, type CredentialStore, type ProviderModule } from '@adport/core';
import { PlausibleClient, type PlausibleCredentials } from './client.js';
import { PlausibleProvider, plausibleSiteId } from './provider.js';
export { PlausibleClient, type PlausibleCredentials, type PlausibleFetch, type PlausibleQuery } from './client.js';
export { PlausibleProvider, plausibleSiteId } from './provider.js';
export { normalizePlausibleUrl, plausibleBaseUrl, PLAUSIBLE_CLOUD_URL } from '@adport/core';

/** Parses a comma-separated list of site domains. */
export function plausibleSiteIds(value: string | undefined): string[] {
  return [...new Set((value ?? '').split(',').map(id => id.trim()).filter(Boolean).map(plausibleSiteId))];
}

/** Stored data uses { api_key, url?, site_ids? }. Without a URL the client uses Plausible Cloud. */
export function plausibleCredentialsFromData(data: Record<string, string> | undefined): PlausibleCredentials | undefined {
  const apiKey = data?.api_key?.trim();
  if (!apiKey) return undefined;
  const siteIds = plausibleSiteIds(data?.site_ids);
  return { apiKey, url: normalizePlausibleUrl(data?.url), ...(siteIds.length ? { siteIds } : {}) };
}
export function plausibleEnvironmentData(): Record<string, string> {
  return { api_key: process.env.PLAUSIBLE_API_KEY ?? '', url: process.env.PLAUSIBLE_URL ?? '', site_ids: process.env.PLAUSIBLE_SITE_IDS ?? '' };
}
/** Unusable values (e.g. a non-https URL) count as absent so one bad record never stops other providers from loading. */
function usableCredentials(data: Record<string, string> | undefined): PlausibleCredentials | undefined {
  try { return plausibleCredentialsFromData(data); } catch { return undefined; }
}
export async function resolvePlausibleCredentials(store: CredentialStore): Promise<PlausibleCredentials | undefined> {
  return usableCredentials((await store.get('plausible'))?.data) ?? usableCredentials(plausibleEnvironmentData());
}
export async function createPlausibleModule(store: CredentialStore): Promise<ProviderModule | undefined> {
  const credentials = await resolvePlausibleCredentials(store);
  if (!credentials) return undefined;
  let client: PlausibleClient;
  try { client = new PlausibleClient(credentials); } catch { return undefined; }
  return { provider: new PlausibleProvider(client), tools: [] };
}
