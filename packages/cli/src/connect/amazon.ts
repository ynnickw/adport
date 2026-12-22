import readline from 'node:readline/promises';
import { AdportError, CredentialStore } from '@adport/core';
import {
  AmazonAdsClient, AmazonAdsProvider, amazonCredentialsFromData, amazonEnvironmentData, buildAmazonAuthUrl, exchangeAmazonCode, isAmazonRegion, parseAmazonRegions,
} from '@adport/provider-amazon';
import type { ProgramIO } from '../program.js';
import { printLocalConnectionIntro, printLocalConnectionSaved } from './local.js';
import { generateOAuthState, openInBrowser } from './oauth.js';

/**
 * Login with Amazon requires an HTTPS return URL, so the local flow cannot use
 * a plain loopback listener: the user pastes the URL Amazon redirected to.
 */
export async function connectAmazon(input: { openBrowser: boolean; io: ProgramIO }): Promise<void> {
  const { io } = input;
  const store = new CredentialStore();
  printLocalConnectionIntro(io, 'Amazon Ads');
  io.out('Use your own Login with Amazon security profile that Amazon approved for the Amazon Ads API.');
  io.out('Add an HTTPS Allowed Return URL in its Web Settings. Set AMAZON_ADS_CLIENT_SECRET in your environment; secrets are never typed at a prompt.');
  const environment = amazonEnvironmentData();
  const imported = amazonCredentialsFromData(environment);
  if (imported) {
    // A refresh token issued elsewhere (for example in Postman) can be imported directly.
    await verifyAndSave(store, io, { client_id: imported.clientId, client_secret: imported.clientSecret, refresh_token: imported.refreshToken,
      ...(environment.token_region ? { token_region: environment.token_region } : {}), ...(environment.regions ? { regions: environment.regions } : {}) });
    return;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const existing = (await store.get('amazon'))?.data;
    const clientId = (await rl.question('LwA client ID (Enter to reuse stored/environment): ')).trim() || environment.client_id || existing?.client_id || '';
    const clientSecret = environment.client_secret || (existing?.client_id === clientId ? existing.client_secret : '') || '';
    if (!clientId || !clientSecret) throw new AdportError('INVALID_INPUT', 'Set AMAZON_ADS_CLIENT_SECRET securely in your environment and provide the LwA client ID.');
    const defaultRegion = environment.token_region || existing?.token_region || 'na';
    const region = ((await rl.question(`Login region for consent (na, eu, fe) [${defaultRegion}]: `)).trim() || defaultRegion).toLowerCase();
    if (!isAmazonRegion(region)) throw new AdportError('INVALID_INPUT', 'Region must be na, eu or fe.');
    const defaultRedirect = process.env.AMAZON_ADS_REDIRECT_URI || (existing?.client_id === clientId ? existing.redirect_uri : '') || '';
    const redirectUri = (await rl.question(`Exact HTTPS Allowed Return URL${defaultRedirect ? ` [${defaultRedirect}]` : ''}: `)).trim() || defaultRedirect;
    const redirect = URL.canParse(redirectUri) ? new URL(redirectUri) : undefined;
    if (!redirect || redirect.protocol !== 'https:' || redirect.username || redirect.password || redirect.hash) {
      throw new AdportError('INVALID_INPUT', 'Login with Amazon requires a complete HTTPS return URL registered for your security profile.');
    }
    const state = generateOAuthState();
    const authUrl = buildAmazonAuthUrl({ clientId, redirectUri, state, region });
    io.out(`Authorize Amazon Ads campaign management for your app:\n  ${authUrl}`);
    if (input.openBrowser) openInBrowser(authUrl);
    const pasted = (await rl.question('After approving, paste the full URL you were redirected to: ')).trim();
    const returned = URL.canParse(pasted) ? new URL(pasted) : undefined;
    if (!returned || returned.origin !== redirect.origin || returned.pathname !== redirect.pathname) throw new AdportError('INVALID_INPUT', 'The pasted URL does not match the return URL used for authorization.');
    if (returned.searchParams.getAll('state').length !== 1 || returned.searchParams.get('state') !== state) throw new AdportError('INVALID_INPUT', 'OAuth state mismatch; start `adport connect amazon` again.');
    if (returned.searchParams.get('error')) throw new AdportError('INVALID_INPUT', 'Amazon authorization was not completed.');
    const code = returned.searchParams.get('code');
    if (!code || returned.searchParams.getAll('code').length !== 1) throw new AdportError('INVALID_INPUT', 'The pasted URL has no authorization code.');
    const refreshToken = await exchangeAmazonCode({ clientId, clientSecret, code, redirectUri, region });
    const regions = environment.regions || existing?.regions;
    await verifyAndSave(store, io, { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, token_region: region, redirect_uri: redirectUri, ...(regions ? { regions } : {}) });
  } finally {
    rl.close();
  }
}

async function verifyAndSave(store: CredentialStore, io: ProgramIO, data: Record<string, string>): Promise<void> {
  parseAmazonRegions(data.regions);
  let latest = data.refresh_token!;
  const credentials = amazonCredentialsFromData(data, async token => { latest = token; })!;
  const accounts = await new AmazonAdsProvider(new AmazonAdsClient(credentials)).listAccounts();
  await store.set({ provider: 'amazon', source: 'byo', data: { ...data, refresh_token: latest } });
  io.out(`Connected: ${accounts.length} Amazon Ads seller or vendor profile(s).`);
  for (const account of accounts) io.out(`  ${account.id}  ${account.name}  ${account.currency ?? ''}`);
  if (!accounts.length) io.out('No profiles were returned. Amazon lists a profile only after the account created a campaign in the advertising console.');
  printLocalConnectionSaved(io);
}
