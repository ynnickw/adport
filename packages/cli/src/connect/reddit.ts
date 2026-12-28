import readline from 'node:readline/promises';
import { CredentialStore } from '@adport/core';
import { buildRedditAuthUrl, exchangeRedditCode, RedditAdsClient, RedditAdsProvider, type RedditCredentials } from '@adport/provider-reddit';
import type { ProgramIO } from '../program.js';
import { authorizeInBrowser, parseLocalRedirect } from './authorize.js';
import { printLocalConnectionIntro, printLocalConnectionSaved } from './local.js';

export async function connectReddit(input: { openBrowser: boolean; conversions?: boolean; io: ProgramIO }): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const store = new CredentialStore();
  try {
    printLocalConnectionIntro(input.io, 'Reddit Ads');
    input.io.out('Create a Reddit developer app at https://www.reddit.com/prefs/apps (type: web app).');
    input.io.out('Reddit requires the redirect URI to match exactly. For local use, register');
    input.io.out('http://localhost:53682 and keep this terminal running during authorization.');
    input.io.out('');

    const existing = await store.get('reddit');
    const conversions = input.conversions === true || existing?.data.scopes?.split(/[\s,]+/).includes('adsconversions') === true;
    const clientId = (await rl.question(`App/client ID${existing?.data.client_id ? ' (Enter to reuse stored)' : ''}: `)).trim()
      || existing?.data.client_id || '';
    const storedSecret = existing?.data.client_id === clientId ? existing.data.client_secret : undefined;
    const clientSecret = (await rl.question(`App secret${storedSecret ? ' (Enter to reuse stored)' : ''}: `)).trim() || storedSecret || '';
    const redirectUri = (await rl.question('Exact redirect URI [http://localhost:53682]: ')).trim()
      || 'http://localhost:53682';
    const userAgent = (await rl.question(
      `Honest User-Agent${existing?.data.user_agent ? ' (Enter to reuse stored)' : ' (e.g. desktop:dev.adport.local:v0.5.2 (by /u/yourname))'}: `,
    )).trim() || existing?.data.user_agent || '';
    if (!clientId || !clientSecret || !userAgent) {
      input.io.err('Missing app id, app secret, or User-Agent. Aborting.');
      process.exitCode = 1;
      return;
    }

    const redirect = parseLocalRedirect(redirectUri, 'Reddit local redirect URI must be http://localhost:<port> or http://127.0.0.1:<port>, optionally with a path.');
    input.io.out(`Authorizing scopes: adsread, adsedit, adsdatadeletion${conversions ? ', adsconversions' : ''} (permanent refresh token).`);
    if (!conversions && existing && !existing.data.scopes) input.io.out('The old grant has no stored scope metadata. Add --conversions if it had conversion-event access.');
    const { refreshToken } = await authorizeInBrowser({
      platform: 'Reddit',
      prompt: input.openBrowser ? 'If the browser did not open, visit' : 'Open this URL in a browser on this machine',
      openBrowser: input.openBrowser,
      io: input.io,
      redirect,
      authUrl: (state) => buildRedditAuthUrl(clientId, redirectUri, state, conversions),
      exchange: (code) => exchangeRedditCode({ clientId, clientSecret, code, redirectUri, userAgent, conversions }),
    });
    const credentials: RedditCredentials = { clientId, clientSecret, refreshToken, userAgent };
    input.io.out('Verifying business and ad-account access…');
    const accounts = await new RedditAdsProvider(new RedditAdsClient(credentials)).listAccounts();
    await store.set({
      provider: 'reddit', source: 'byo',
      data: { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, user_agent: userAgent,
        scopes: `adsread,adsedit,adsdatadeletion${conversions ? ',adsconversions' : ''}` },
    });
    input.io.out(`✓ Connected. ${accounts.length} accessible Reddit ad account(s).`);
    for (const account of accounts) input.io.out(`  ${account.id}  ${account.name}${account.currency ? `  ${account.currency}` : ''}`);
    printLocalConnectionSaved(input.io);
    input.io.out('Try:  adport accounts --provider reddit   ·   adport report --provider reddit   ·   adport mcp');
  } finally {
    rl.close();
  }
}
