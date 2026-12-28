import { FileResourceSecretStore, resolveOAuthCredentials, type CredentialStore, type ProviderModule } from '@adport/core';
import { SpotifyAdsClient, type SpotifyCredentials } from './client.js';
import { SpotifyAdsProvider } from './provider.js';
import { spotifyTools } from './tools.js';
export { SpotifyAdsClient, SPOTIFY_API_BASE, SPOTIFY_TOKEN_URL, buildSpotifyAuthUrl, exchangeSpotifyCode, type SpotifyCredentials } from './client.js';
export { SpotifyAdsProvider } from './provider.js';
export { spotifyTools } from './tools.js';
export { accountSchema, campaignSchema, draftSchema, adSetSchema, reportSchema } from './schemas.js';

export function resolveSpotifyCredentials(store: CredentialStore): Promise<SpotifyCredentials | undefined> {
  return resolveOAuthCredentials('spotify', store);
}

export async function createSpotifyModule(store: CredentialStore): Promise<ProviderModule | undefined> {
  const credentials = await resolveSpotifyCredentials(store);
  if (!credentials) return undefined;
  const provider = new SpotifyAdsProvider(new SpotifyAdsClient(credentials), undefined, { resourceSecrets: new FileResourceSecretStore() });
  return { provider, tools: spotifyTools(provider) };
}
