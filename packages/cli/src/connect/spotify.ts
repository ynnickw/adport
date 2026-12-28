import readline from 'node:readline/promises';
import { AdportError, CredentialStore } from '@adport/core';
import { SpotifyAdsClient, SpotifyAdsProvider, buildSpotifyAuthUrl, exchangeSpotifyCode } from '@adport/provider-spotify';
import type { ProgramIO } from '../program.js';
import { authorizeInBrowser, parseLocalRedirect } from './authorize.js';
import { printLocalConnectionIntro, printLocalConnectionSaved } from './local.js';

export async function connectSpotify(input: { openBrowser: boolean; io: ProgramIO }): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const store = new CredentialStore();
  try {
    printLocalConnectionIntro(input.io, 'Spotify Ads');
    input.io.out('Create your own app at developer.spotify.com/dashboard, select Ads API, and accept the Ads API terms in Ads Manager for that client ID.');
    input.io.out('Allowlisting can take one hour. Register http://127.0.0.1:53685/callback as the exact local redirect URI.');
    const existing = (await store.get('spotify'))?.data;
    const clientId = (await rl.question('Client ID (Enter to reuse stored/environment): ')).trim() || existing?.client_id || process.env.SPOTIFY_CLIENT_ID || '';
    const clientSecret = process.env.SPOTIFY_CLIENT_SECRET || existing?.client_secret || '';
    if (!clientId || !clientSecret) {
      throw new AdportError('INVALID_INPUT', 'Set SPOTIFY_CLIENT_SECRET securely in your terminal environment and provide a client ID. Secrets are not requested through echoed terminal prompts.');
    }
    const redirectUri = (await rl.question('Exact local redirect URI [http://127.0.0.1:53685/callback]: ')).trim() || 'http://127.0.0.1:53685/callback';
    const redirect = parseLocalRedirect(redirectUri, 'Use an http://127.0.0.1:<port> loopback callback registered on your Spotify app.', ['127.0.0.1']);
    let refreshToken = await authorizeInBrowser({
      platform: 'Spotify',
      prompt: 'Authorize your own Spotify Ads app',
      openBrowser: input.openBrowser,
      io: input.io,
      redirect,
      authUrl: (state) => buildSpotifyAuthUrl(clientId, redirectUri, state),
      exchange: (code) => exchangeSpotifyCode({ clientId, clientSecret, code, redirectUri }),
    });
    const client = new SpotifyAdsClient({ clientId, clientSecret, refreshToken, onRefreshToken: async token => { refreshToken = token; } });
    const accounts = await new SpotifyAdsProvider(client).listAccounts();
    await store.set({ provider: 'spotify', source: 'byo', data: { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, redirect_uri: redirectUri } });
    input.io.out(`Connected: ${accounts.length} accessible Spotify ad account(s).`);
    for (const account of accounts) input.io.out(`  ${account.id}  ${account.name}  ${account.currency}`);
    printLocalConnectionSaved(input.io);
  } finally {
    rl.close();
  }
}
