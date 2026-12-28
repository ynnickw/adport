import readline from 'node:readline/promises';
import { AdportError, CredentialStore } from '@adport/core';
import { EBAY_MARKETPLACES, EbayClient, EbayProvider, buildEbayAuthUrl, ebayEnvironment, exchangeEbayCode } from '@adport/provider-ebay';
import type { ProgramIO } from '../program.js';
import { resolveOAuthApp } from './authorize.js';
import { printLocalConnectionIntro, printLocalConnectionSaved } from './local.js';
import { generateOAuthState, openInBrowser } from './oauth.js';

/** eBay redirects to the RuName's HTTPS Auth Accepted URL, so the seller pastes that address back here. */
function authorizationCode(pasted: string, state: string): string {
  if (!URL.canParse(pasted)) throw new AdportError('INVALID_INPUT', 'Paste the complete address of the page eBay redirected you to, including ?code= and &state=.');
  const params = new URL(pasted).searchParams;
  if (params.has('error') || !params.has('code')) throw new AdportError('INVALID_INPUT', 'eBay did not return an authorization code. The seller declined or the RuName accept URL is misconfigured.');
  if (params.getAll('state').length !== 1 || params.get('state') !== state) throw new AdportError('INVALID_INPUT', 'The pasted address belongs to another authorization request (state mismatch). Start again.');
  return params.get('code')!;
}

export async function connectEbay(input: { openBrowser: boolean; io: ProgramIO }): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const store = new CredentialStore();
  try {
    printLocalConnectionIntro(input.io, 'eBay Promoted Listings');
    input.io.out('Create a keyset at developer.ebay.com (Production or Sandbox) and a RuName under User Tokens → "Get a Token from eBay via Your Application".');
    input.io.out('Set the RuName\'s Auth Accepted URL to an HTTPS page you control; after consent you paste that page\'s address back here.');
    input.io.out('Scopes requested: sell.marketing, sell.marketing.readonly, sell.account.readonly and commerce.identity.readonly (the eBay user ID, used by Adport Cloud to honor account deletion notices). Connecting changes nothing on eBay.');
    const existing = (await store.get('ebay'))?.data;
    const { clientId, clientSecret } = resolveOAuthApp('EBAY', await rl.question('App ID / client ID (Enter to reuse stored/environment): '), existing);
    if (!clientId || !clientSecret) {
      throw new AdportError('INVALID_INPUT', 'Set EBAY_CLIENT_SECRET (the keyset Cert ID) securely in your terminal environment and provide an App ID. Secrets are not requested through echoed terminal prompts.');
    }
    // A RuName and its environment belong to one keyset.
    const stored = existing?.client_id === clientId ? existing : undefined;
    const ruName = (await rl.question('RuName (eBay redirect URL name; Enter to reuse stored/environment): ')).trim() || stored?.ru_name || process.env.EBAY_RU_NAME || '';
    if (!/^[A-Za-z0-9_-]{1,255}$/.test(ruName)) throw new AdportError('INVALID_INPUT', 'Provide the RuName exactly as shown in the eBay developer portal.');
    const defaultEnvironment = ebayEnvironment(stored?.environment || process.env.EBAY_ENVIRONMENT || undefined);
    const environment = ebayEnvironment((await rl.question(`Environment, production or sandbox [${defaultEnvironment}]: `)).trim() || defaultEnvironment);
    const defaultMarketplaces = existing?.marketplaces || process.env.EBAY_MARKETPLACE_IDS || 'EBAY_US';
    const marketplaces = ((await rl.question(`Marketplaces, comma-separated (${Object.keys(EBAY_MARKETPLACES).join(', ')}) [${defaultMarketplaces}]: `)).trim() || defaultMarketplaces)
      .split(',').map(id => id.trim().toUpperCase()).filter(Boolean);
    const state = generateOAuthState();
    const authUrl = buildEbayAuthUrl({ clientId, ruName, state, environment });
    input.io.out(`Sign in as the eBay seller and grant access:\n  ${authUrl}`);
    if (input.openBrowser) openInBrowser(authUrl);
    const code = authorizationCode((await rl.question('Paste the address eBay redirected you to: ')).trim(), state);
    const { refreshToken, refreshTokenExpiresAt } = await exchangeEbayCode({ clientId, clientSecret, ruName, code, environment });
    // Store only after the grant reads eligibility; an ineligible seller gets eBay's reason and the previous connection stays.
    const accounts = await new EbayProvider(new EbayClient({ clientId, clientSecret, refreshToken, environment }), marketplaces).listAccounts();
    await store.set({ provider: 'ebay', source: 'byo', data: {
      client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, ru_name: ruName, environment, marketplaces: marketplaces.join(','),
      ...(refreshTokenExpiresAt ? { refresh_token_expires_at: String(refreshTokenExpiresAt) } : {}),
    } });
    input.io.out(`Connected (${environment}): ${accounts.length} eligible eBay marketplace(s).`);
    for (const account of accounts) input.io.out(`  ${account.id}  ${account.name}  ${account.currency ?? ''}`);
    if (refreshTokenExpiresAt) input.io.out(`The eBay refresh token expires ${new Date(refreshTokenExpiresAt * 1000).toISOString().slice(0, 10)}; reconnect before then.`);
    printLocalConnectionSaved(input.io);
  } finally {
    rl.close();
  }
}
