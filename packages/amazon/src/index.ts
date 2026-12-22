import type { CredentialStore, ProviderModule } from '@adport/core';
import { AmazonAdsClient, AMAZON_REGIONS, isAmazonRegion, type AmazonCredentials, type AmazonRegion } from './client.js';
import { AmazonAdsProvider } from './provider.js';
import { amazonTools } from './tools.js';
export {
  AmazonAdsClient, AMAZON_ENDPOINTS, AMAZON_REGIONS, AMAZON_SCOPE, buildAmazonAuthUrl, exchangeAmazonCode, isAmazonRegion, parseAmazonJson,
  type AmazonCredentials, type AmazonRegion, type AmazonScope,
} from './client.js';
export { AmazonAdsProvider, NORMALIZED_ATTRIBUTION_WINDOW, reportRequest, type AmazonProviderOptions } from './provider.js';
export { amazonTools } from './tools.js';
export { campaignSchema, keywordSchema, profileSchema, type AmazonCampaign, type AmazonKeyword, type AmazonProfile } from './schemas.js';

/** `regions` is a comma-separated subset of na,eu,fe; empty searches all three. */
export function parseAmazonRegions(value: string | undefined): AmazonRegion[] | undefined {
  const regions = (value ?? '').split(',').map(region => region.trim().toLowerCase()).filter(Boolean);
  if (!regions.length) return undefined;
  if (!regions.every(isAmazonRegion)) throw new Error(`Amazon regions must be a comma-separated subset of ${AMAZON_REGIONS.join(', ')}.`);
  return [...new Set(regions)];
}

export function amazonCredentialsFromData(data: Record<string, string> | undefined, onRefreshToken?: AmazonCredentials['onRefreshToken']): AmazonCredentials | undefined {
  const clientId = data?.client_id?.trim(), clientSecret = data?.client_secret?.trim(), refreshToken = data?.refresh_token?.trim();
  if (!clientId || !clientSecret || !refreshToken) return undefined;
  const region = data?.token_region?.trim().toLowerCase();
  const tokenRegion = isAmazonRegion(region) ? region : undefined;
  const regions = parseAmazonRegions(data?.regions);
  return { clientId, clientSecret, refreshToken, ...(tokenRegion ? { tokenRegion } : {}), ...(regions ? { regions } : {}), ...(onRefreshToken ? { onRefreshToken } : {}) };
}

export function amazonEnvironmentData(): Record<string, string> {
  return {
    client_id: process.env.AMAZON_ADS_CLIENT_ID ?? '', client_secret: process.env.AMAZON_ADS_CLIENT_SECRET ?? '',
    refresh_token: process.env.AMAZON_ADS_REFRESH_TOKEN ?? '', token_region: process.env.AMAZON_ADS_REGION ?? '', regions: process.env.AMAZON_ADS_REGIONS ?? '',
  };
}

export async function resolveAmazonCredentials(store: CredentialStore): Promise<AmazonCredentials | undefined> {
  const stored = amazonCredentialsFromData((await store.get('amazon'))?.data, async refreshToken => {
    const latest = await store.get('amazon');
    if (latest) await store.set({ provider: 'amazon', source: latest.source, data: { ...latest.data, refresh_token: refreshToken } });
  });
  return stored ?? amazonCredentialsFromData(amazonEnvironmentData());
}

export async function createAmazonModule(store: CredentialStore): Promise<ProviderModule | undefined> {
  const credentials = await resolveAmazonCredentials(store);
  if (!credentials) return undefined;
  const provider = new AmazonAdsProvider(new AmazonAdsClient(credentials));
  return { provider, tools: amazonTools(provider) };
}
