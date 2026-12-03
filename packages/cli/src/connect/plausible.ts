import { AdportError, CredentialStore } from '@adport/core';
import { PlausibleClient, PlausibleProvider, plausibleCredentialsFromData, plausibleEnvironmentData } from '@adport/provider-plausible';
import type { ProgramIO } from '../program.js';
import { printLocalConnectionIntro, printLocalConnectionSaved } from './local.js';

export async function connectPlausible(input: { io: ProgramIO; fetchImpl?: typeof fetch; store?: CredentialStore }): Promise<void> {
  printLocalConnectionIntro(input.io, 'Plausible');
  input.io.out('Create a Stats API key in Plausible under Settings → API Keys for the team that owns the sites. Plausible Cloud requires the Business plan.');
  input.io.out('This local flow imports PLAUSIBLE_API_KEY (and PLAUSIBLE_URL for a self-hosted instance) from your environment; the key is never echoed or typed at a prompt.');
  const credentials = plausibleCredentialsFromData(plausibleEnvironmentData());
  if (!credentials) throw new AdportError('INVALID_INPUT', 'Set PLAUSIBLE_API_KEY securely in your environment, then run `adport connect plausible` again.');
  const accounts = await new PlausibleProvider(new PlausibleClient(credentials, input.fetchImpl)).listAccounts();
  await (input.store ?? new CredentialStore()).set({ provider: 'plausible', source: 'byo', data: {
    url: credentials.url!, api_key: credentials.apiKey, ...(credentials.siteIds ? { site_ids: credentials.siteIds.join(',') } : {}) } });
  input.io.out(`Connected to ${credentials.url}: ${accounts.length} Plausible site(s).`);
  for (const account of accounts) input.io.out(`  ${account.id}${account.timezone ? `  (${account.timezone})` : ''}`);
  printLocalConnectionSaved(input.io);
}
