import readline from 'node:readline/promises';
import { AdportError, CredentialStore, GTM_SCOPES } from '@adport/core';
import { GtmClient, GtmProvider } from '@adport/provider-gtm';
import { buildGoogleAuthUrl, exchangeGoogleCode } from '@adport/provider-google';
import type { ProgramIO } from '../program.js';
import { authorizeInBrowser } from './authorize.js';
import { printLocalConnectionIntro, printLocalConnectionSaved } from './local.js';
import { generatePkce } from './oauth.js';

export async function connectGtm(input: { openBrowser: boolean; io: ProgramIO }): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const store = new CredentialStore();
  try {
    printLocalConnectionIntro(input.io, 'Google Tag Manager');
    input.io.out('Enable Tag Manager API in your Google Cloud project and create an OAuth Desktop app client.');
    input.io.out('This flow requests container editing, version creation and publishing. Every change uses preview/apply.');
    const existing = (await store.get('gtm'))?.data;
    const clientId = (await rl.question('OAuth client ID (Enter to reuse stored/environment): ')).trim() || existing?.client_id || process.env.GTM_CLIENT_ID || '';
    const clientSecret = existing?.client_secret || process.env.GTM_CLIENT_SECRET || '';
    if (!clientId || !clientSecret) throw new AdportError('INVALID_INPUT', 'Set GTM_CLIENT_SECRET securely in your terminal and provide the OAuth client ID.');
    const pkce = generatePkce();
    const { refreshToken } = await authorizeInBrowser({
      platform: 'GTM',
      prompt: 'Authorize your Google Tag Manager connection',
      openBrowser: input.openBrowser,
      io: input.io,
      authUrl: (state, redirectUri) => buildGoogleAuthUrl(clientId, redirectUri, pkce.challenge, state, GTM_SCOPES),
      exchange: (code, redirectUri) => exchangeGoogleCode({ clientId, clientSecret, code, redirectUri, codeVerifier: pkce.verifier }),
    });
    const accounts = await new GtmProvider(new GtmClient({ clientId, clientSecret, refreshToken })).listAccounts();
    await store.set({ provider: 'gtm', source: 'byo', data: { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken } });
    input.io.out(`Connected: ${accounts.length} accessible Google Tag Manager account(s).`);
    printLocalConnectionSaved(input.io);
  } finally { rl.close(); }
}
