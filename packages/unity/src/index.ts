import type { CredentialStore, ProviderModule } from '@adport/core';
import { UnityClient, type UnityCredentials } from './client.js';
import { UnityProvider } from './provider.js';
import { unityTools } from './tools.js';
export { UnityClient, UNITY_API_ORIGIN, type UnityCredentials } from './client.js';
export { UnityProvider, UNITY_REPORT_DEFINITIONS } from './provider.js';
export { unityTools } from './tools.js';
export { campaignSchema, applicationSchema, statsRowSchema, type UnityCampaign, type UnityApplication } from './schemas.js';

export function unityCredentialsFromData(data: Record<string, string> | undefined): UnityCredentials | undefined {
  const keyId = data?.key_id?.trim(), secretKey = data?.secret_key?.trim(), organizationId = data?.organization_id?.trim();
  return keyId && secretKey && organizationId ? { keyId, secretKey, organizationId } : undefined;
}
export function unityEnvironmentData(): Record<string, string> {
  return {
    key_id: process.env.UNITY_KEY_ID ?? '',
    secret_key: process.env.UNITY_SECRET_KEY ?? '',
    organization_id: process.env.UNITY_ORGANIZATION_ID ?? '',
  };
}
export async function resolveUnityCredentials(store: CredentialStore): Promise<UnityCredentials | undefined> {
  return unityCredentialsFromData((await store.get('unity'))?.data) ?? unityCredentialsFromData(unityEnvironmentData());
}
export async function createUnityModule(store: CredentialStore): Promise<ProviderModule | undefined> {
  const credentials = await resolveUnityCredentials(store);
  if (!credentials) return undefined;
  const provider = new UnityProvider(new UnityClient(credentials));
  return { provider, tools: unityTools(provider) };
}
