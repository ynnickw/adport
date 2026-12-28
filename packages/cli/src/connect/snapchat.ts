import readline from 'node:readline/promises';
import { AdportError, CredentialStore } from '@adport/core';
import { SnapchatAdsClient, SnapchatAdsProvider, buildSnapchatAuthUrl, exchangeSnapchatCode } from '@adport/provider-snapchat';
import type { ProgramIO } from '../program.js';
import { authorizeInBrowser, parseLocalRedirect } from './authorize.js';
import { printLocalConnectionIntro, printLocalConnectionSaved } from './local.js';

export async function connectSnapchat(input: { openBrowser: boolean; io: ProgramIO }): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const store = new CredentialStore();
  try {
    printLocalConnectionIntro(input.io, 'Snapchat Ads');
    input.io.out('In Snap Business Manager → Business Details → OAuth Apps, create your own app.');
    input.io.out('Register the exact local callback http://127.0.0.1:53684/callback (or supply your registered local callback below).');
    const existing = (await store.get('snapchat'))?.data;
    const clientId = (await rl.question('Client ID (Enter to reuse stored/environment): ')).trim() || process.env.SNAPCHAT_CLIENT_ID || existing?.client_id || '';
    const clientSecret = process.env.SNAPCHAT_CLIENT_SECRET || (existing?.client_id === clientId ? existing.client_secret : '') || '';
    if (!clientId || !clientSecret) {
      throw new AdportError('INVALID_INPUT', 'Set SNAPCHAT_CLIENT_SECRET securely in your terminal environment and provide a client ID. Secrets are not requested through echoed terminal prompts.');
    }
    const defaultRedirect = (existing?.client_id === clientId && existing.redirect_uri) || 'http://127.0.0.1:53684/callback';
    const redirectUri = (await rl.question(`Exact local redirect URI [${defaultRedirect}]: `)).trim() || defaultRedirect;
    const redirect = parseLocalRedirect(redirectUri, 'Use an http://127.0.0.1:<port> or http://localhost:<port> loopback callback.');
    let refreshToken = await authorizeInBrowser({
      platform: 'Snapchat',
      prompt: 'Authorize your own app (read/write marketing access)',
      openBrowser: input.openBrowser,
      io: input.io,
      redirect,
      authUrl: (state) => buildSnapchatAuthUrl(clientId, redirectUri, state),
      exchange: (code) => exchangeSnapchatCode({ clientId, clientSecret, code, redirectUri }),
    });
    const client = new SnapchatAdsClient({ clientId, clientSecret, refreshToken, onRefreshToken: async token => { refreshToken = token; } });
    const accounts = await new SnapchatAdsProvider(client).listAccounts();
    await store.set({ provider: 'snapchat', source: 'byo', data: { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, redirect_uri: redirectUri } });
    input.io.out(`Connected: ${accounts.length} accessible Snapchat ad account(s).`);
    for (const account of accounts) input.io.out(`  ${account.id}  ${account.name}  ${account.currency}`);
    printLocalConnectionSaved(input.io);
  } finally {
    rl.close();
  }
}
