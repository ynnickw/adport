import { normalizePostHogHost, posthogProjectId, type CredentialStore, type ProviderModule } from '@adport/core';
import { PostHogClient, type PostHogCredentials } from './client.js';
import { PostHogProvider } from './provider.js';
export { PostHogClient, type PostHogBearerCredentials, type PostHogCredentials, type HogQLResult, type HogQLValue } from './client.js';
export { PostHogProvider, posthogGoalId, POSTHOG_READ_SCOPES } from './provider.js';
export { POSTHOG_CLOUD_HOSTS, normalizePostHogHost, posthogProjectId, type PostHogRegion } from '@adport/core';

/** Stored data uses { host, personal_api_key, project_id }; all are required. project_id may list several IDs separated by commas. */
export function posthogCredentialsFromData(data: Record<string, string> | undefined): PostHogCredentials | undefined {
  const host = data?.host?.trim(), personalApiKey = data?.personal_api_key?.trim(), projects = data?.project_id?.trim();
  if (!host || !personalApiKey || !projects) return undefined;
  return { host: normalizePostHogHost(host), personalApiKey, projectIds: [...new Set(projects.split(',').map(id => posthogProjectId(id)))] };
}
export function posthogEnvironmentData(): Record<string, string> {
  return { host: process.env.POSTHOG_HOST ?? '', personal_api_key: process.env.POSTHOG_PERSONAL_API_KEY ?? '', project_id: process.env.POSTHOG_PROJECT_ID ?? '' };
}
/** Unusable values (e.g. a non-https host) count as absent so one bad record never stops other providers from loading. */
function usableCredentials(data: Record<string, string> | undefined): PostHogCredentials | undefined {
  try { return posthogCredentialsFromData(data); } catch { return undefined; }
}
export async function resolvePostHogCredentials(store: CredentialStore): Promise<PostHogCredentials | undefined> {
  return usableCredentials((await store.get('posthog'))?.data) ?? usableCredentials(posthogEnvironmentData());
}
export async function createPostHogModule(store: CredentialStore): Promise<ProviderModule | undefined> {
  const credentials = await resolvePostHogCredentials(store);
  if (!credentials) return undefined;
  let client: PostHogClient;
  try { client = new PostHogClient(credentials); } catch { return undefined; }
  return { provider: new PostHogProvider(client), tools: [] };
}
