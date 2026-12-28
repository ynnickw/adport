import readline from 'node:readline/promises';
import { AdportError, CredentialStore } from '@adport/core';
import { PINTEREST_ADS_SCOPES, PinterestAdsClient, PinterestAdsProvider, buildPinterestAuthUrl, exchangePinterestCode, pinterestAuthorizationScopes } from '@adport/provider-pinterest';
import type { ProgramIO } from '../program.js';
import { authorizeInBrowser, parseLocalRedirect, resolveOAuthApp } from './authorize.js';
import { printLocalConnectionIntro, printLocalConnectionSaved } from './local.js';

export async function connectPinterest(input: { openBrowser: boolean; pinManagement?: boolean; secretPins?: boolean; catalogManagement?: boolean; io: ProgramIO }): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const store = new CredentialStore();
  try {
    printLocalConnectionIntro(input.io, 'Pinterest Ads');
    input.io.out('Register your own app at developers.pinterest.com/apps and obtain Trial access for your own account or Standard access for external users.');
    input.io.out('Register http://localhost:53686/callback as an exact redirect URI on your app.');
    const existing = (await store.get('pinterest'))?.data;
    const storedScopes = existing?.scopes?.split(',') ?? [];
    const access = {
      pinManagement: storedScopes.includes('pins:write') || input.pinManagement,
      secretPins: storedScopes.includes('pins:write_secret') || input.secretPins,
      catalogManagement: storedScopes.includes('catalogs:write') || input.catalogManagement,
    };
    input.io.out(access.secretPins ? 'Secret Pin management additionally requests boards:read_secret, boards:write_secret, pins:read_secret and pins:write_secret. This permits access to private content. Your app must have native access to these scopes. No content is created by connecting.' : access.pinManagement ? 'Pin management requests Ads, public boards, public Pins and user-account permissions. Secret content requires --secret-pins separately. Your app must have native access to these scopes. No content is created by connecting.' : 'This flow requests ads:read and ads:write only. Use --pin-management for public Pin/image/video management, or --secret-pins to additionally authorize secret content.');
    if (access.catalogManagement) input.io.out('Catalog management additionally requests catalogs:read and catalogs:write. Connecting does not create catalogs, feeds or products.');
    if (storedScopes.length > PINTEREST_ADS_SCOPES.length) input.io.out('Extra permissions of the stored connection are asked for again. To drop them, run `adport disconnect pinterest` before you connect.');
    else if (existing && !existing.scopes) input.io.out('The stored connection does not say which permissions it has. If you used --pin-management, --secret-pins or --catalog-management before, stop here and add them again.');
    const { clientId, clientSecret } = resolveOAuthApp('PINTEREST', await rl.question('App ID (Enter to reuse stored/environment): '), existing);
    if (!clientId || !clientSecret) throw new AdportError('INVALID_INPUT', 'Set PINTEREST_CLIENT_SECRET securely in your terminal environment and provide an app ID. Secrets are not requested through echoed terminal prompts.');
    const redirectUri = (await rl.question('Exact local redirect URI [http://localhost:53686/callback]: ')).trim() || 'http://localhost:53686/callback';
    const redirect = parseLocalRedirect(redirectUri, 'Use an http://localhost:<port> or http://127.0.0.1:<port> callback registered on your Pinterest app.');
    let refreshToken = await authorizeInBrowser({
      platform: 'Pinterest',
      prompt: 'Authorize your own Pinterest app',
      openBrowser: input.openBrowser,
      io: input.io,
      redirect,
      authUrl: (state) => buildPinterestAuthUrl(clientId, redirectUri, state, access),
      exchange: (code) => exchangePinterestCode({ clientId, clientSecret, code, redirectUri, ...access }),
    });
    const client = new PinterestAdsClient({ clientId, clientSecret, refreshToken, onRefreshToken: async token => { refreshToken = token; } });
    const accounts = await new PinterestAdsProvider(client).listAccounts();
    await store.set({ provider: 'pinterest', source: 'byo', data: { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, redirect_uri: redirectUri, scopes: pinterestAuthorizationScopes(access).join(',') } });
    input.io.out(`Connected: ${accounts.length} accessible Pinterest ad account(s).`);
    for (const account of accounts) input.io.out(`  ${account.id}  ${account.name}  ${account.currency ?? ''}`);
    printLocalConnectionSaved(input.io);
  } finally {
    rl.close();
  }
}
