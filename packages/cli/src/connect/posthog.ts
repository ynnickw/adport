import { AdportError, CredentialStore } from '@adport/core';
import { PostHogClient, PostHogProvider, posthogCredentialsFromData, posthogEnvironmentData } from '@adport/provider-posthog';
import type { ProgramIO } from '../program.js';
import { printLocalConnectionIntro, printLocalConnectionSaved } from './local.js';

export async function connectPostHog(input: { io: ProgramIO; fetchImpl?: typeof fetch; store?: CredentialStore }): Promise<void> {
  printLocalConnectionIntro(input.io, 'PostHog');
  input.io.out('Create a personal API key in PostHog under Settings → Personal API keys. Limit it to the project and grant only project:read, action:read, event_definition:read and query:read.');
  input.io.out('This local flow imports POSTHOG_HOST (us, eu or a self-hosted URL), POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID from your environment; the key is never echoed or typed at a prompt.');
  const credentials = posthogCredentialsFromData(posthogEnvironmentData());
  if (!credentials) throw new AdportError('INVALID_INPUT', 'Set POSTHOG_HOST, POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID securely in your environment, then run `adport connect posthog` again.');
  const projects = await new PostHogProvider(new PostHogClient(credentials, input.fetchImpl)).listAccounts();
  await (input.store ?? new CredentialStore()).set({ provider: 'posthog', source: 'byo',
    data: { host: credentials.host, personal_api_key: credentials.personalApiKey, project_id: credentials.projectIds.join(',') } });
  input.io.out(`Connected to ${credentials.host}: ${projects.length} PostHog project(s) selected.`);
  for (const project of projects) input.io.out(`  ${project.id}  ${project.name}`);
  printLocalConnectionSaved(input.io);
}
