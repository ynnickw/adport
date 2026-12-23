import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import YAML from 'yaml';
import { CredentialStore } from '@adport/core';
import { GoogleAdsRestClient, type GoogleCredentials } from '@adport/provider-google';
import type { ProgramIO } from '../program.js';
import {
  buildGoogleAuthUrl,
  exchangeCodeForTokens,
  generateOAuthState,
  generatePkce,
  openInBrowser,
  parseClientSecretJson,
  startLoopbackServer,
} from './oauth.js';
import { printLocalConnectionIntro, printLocalConnectionSaved } from './local.js';

export interface ConnectGoogleOptions {
  openBrowser: boolean;
  dataManager?: boolean;
  io: ProgramIO;
}

/**
 * Guided Google Ads connection using Cloud project API access and OAuth.
 */
export async function connectGoogle({ openBrowser, dataManager = false, io }: ConnectGoogleOptions): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const store = new CredentialStore();
  try {
    printLocalConnectionIntro(io, 'Google Ads');
    if (dataManager) {
      io.out('Data Manager is explicitly requested: OAuth will also request the datamanager scope for conversion imports and customer lists.');
      io.out('Enable Data Manager API in the same Google Cloud project first. Existing grants are unchanged until you approve consent.');
    }
    io.out('Google may show "Google has not verified this app" for a private/unverified');
    io.out('OAuth project. The developer shown will be your project contact. That warning');
    io.out('is expected for BYO personal use; a verified Adport screen is Cloud-only.');
    io.out('');
    // Re-auth fast path: keep the stored OAuth client and
    // only redo the browser consent (covers expired/revoked refresh tokens).
    const existing = await store.get('google');
    if (existing?.data.client_id && existing.data.client_secret) {
      const answer = (
        await rl.question(
          'Existing Google connection found. Re-authorize with the same OAuth client? [Y/n] ',
        )
      )
        .trim()
        .toLowerCase();
      if (answer !== 'n' && answer !== 'no') {
        const refreshToken = await runOAuthFlow(
          existing.data.client_id,
          existing.data.client_secret,
          openBrowser,
          io,
          dataManager,
        );
        await verifyAndSave(
          {
            clientId: existing.data.client_id,
            clientSecret: existing.data.client_secret,
            refreshToken,
            loginCustomerId: existing.data.login_customer_id || undefined,
          },
          store,
          io,
          dataManager,
        );
        return;
      }
    }

    io.out('Connecting Google Ads. You need (the wizard guides each step):');
    io.out('  1. A Google Cloud project with Google Ads API access: https://console.cloud.google.com/apis/api/googleads.googleapis.com/overview');
    io.out('     For production accounts, the project needs Explorer, Basic, or Standard access.');
    io.out('  2. An OAuth "Desktop app" client in that project: https://console.cloud.google.com/apis/credentials');
    io.out('     Enable Google Ads API; choose External; add yourself as a test user.');
    io.out('     Suggested private app name: "Adport Local – <your organization>".');
    io.out('');

    // Fast path: import an existing google-ads.yaml (the ecosystem convention).
    const imported = await tryImportGoogleAdsYaml(rl, io);
    let creds: GoogleCredentials;
    if (imported) {
      creds = imported;
      if (dataManager && (await new GoogleAdsRestClient(creds).dataManagerAccess()).scope_status !== 'GRANTED') creds.refreshToken = await runOAuthFlow(creds.clientId, creds.clientSecret, openBrowser, io, true);
    } else {
      let clientId = '';
      let clientSecret = '';
      const secretPath = (
        await rl.question('Path to downloaded client_secret_*.json (or press Enter to type id/secret manually): ')
      ).trim();
      if (secretPath) {
        const parsed = parseClientSecretJson(await fs.readFile(expandHome(secretPath), 'utf8'));
        clientId = parsed.clientId;
        clientSecret = parsed.clientSecret;
      } else {
        clientId = (await rl.question('OAuth client id: ')).trim();
        clientSecret = (await rl.question('OAuth client secret: ')).trim();
      }

      if (!clientId || !clientSecret) {
        io.err('Missing OAuth client credentials. Aborting.');
        process.exitCode = 1;
        return;
      }

      const loginCustomerId =
        (await rl.question('Manager (MCC) customer id for login-customer-id (Enter to skip): ')).trim() || undefined;

      const refreshToken = await runOAuthFlow(clientId, clientSecret, openBrowser, io, dataManager);
      creds = { clientId, clientSecret, refreshToken, loginCustomerId };
    }

    await verifyAndSave(creds, store, io, dataManager);
  } finally {
    rl.close();
  }
}

async function runOAuthFlow(
  clientId: string,
  clientSecret: string,
  openBrowser: boolean,
  io: ProgramIO,
  dataManager = false,
): Promise<string> {
  io.out('');
  io.out(`Starting the OAuth flow (scopes: Google Ads${dataManager ? ' + Data Manager' : ''}). A browser window should open;`);
  io.out('sign in with the Google account that can access your ad accounts.');
  const pkce = generatePkce();
  const state = generateOAuthState();
  const loopback = await startLoopbackServer('127.0.0.1', state);
  const authUrl = buildGoogleAuthUrl(clientId, loopback.redirectUri, pkce.challenge, state, dataManager);
  if (openBrowser) {
    openInBrowser(authUrl);
    io.out(`If the browser did not open, visit:\n  ${authUrl}`);
  } else {
    io.out(`Open this URL in a browser on this machine (or SSH port-forward the shown port):\n  ${authUrl}`);
  }
  try {
    const code = await loopback.waitForCode;
    const tokens = await exchangeCodeForTokens({
      clientId,
      clientSecret,
      code,
      redirectUri: loopback.redirectUri,
      codeVerifier: pkce.verifier,
    });
    return tokens.refreshToken;
  } finally {
    loopback.close();
  }
}

async function verifyAndSave(creds: GoogleCredentials, store: CredentialStore, io: ProgramIO, dataManager = false): Promise<void> {
  io.out('Verifying access…');
  const client = new GoogleAdsRestClient(creds);
  const customers = await client.listAccessibleCustomers();
  if (dataManager) {
    const access = await client.dataManagerAccess();
    if (access.scope_status === 'MISSING') throw new Error('Data Manager scope was not granted. The previous stored connection has been preserved.');
    io.out(`Data Manager OAuth scope: ${access.scope_status}. API enablement and native event eligibility are checked during validate-only previews.`);
  }
  await store.set({
    provider: 'google',
    source: 'byo',
    data: {
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: creds.refreshToken,
      ...(creds.loginCustomerId ? { login_customer_id: creds.loginCustomerId } : {}),
    },
  });
  io.out('');
  io.out(`✓ Connected. ${customers.length} accessible customer id(s): ${customers.join(', ')}`);
  printLocalConnectionSaved(io);
  io.out('');
  io.out('If this token expires again in ~7 days: your OAuth consent screen is in "Testing"');
  io.out('status. Set it to "In production" at console.cloud.google.com/apis/credentials/consent');
  io.out('(no verification needed for your own use; refresh tokens then stop expiring weekly).');
  io.out('');
  io.out('Try:  adport accounts   ·   adport report --provider google   ·   adport mcp');
}

async function tryImportGoogleAdsYaml(
  rl: readline.Interface,
  io: ProgramIO,
): Promise<GoogleCredentials | undefined> {
  const candidates = [
    process.env.GOOGLE_ADS_CONFIGURATION_FILE_PATH,
    path.join(os.homedir(), 'google-ads.yaml'),
  ].filter((p): p is string => Boolean(p));
  for (const candidate of candidates) {
    let raw: string;
    try {
      raw = await fs.readFile(candidate, 'utf8');
    } catch {
      continue;
    }
    const parsed = YAML.parse(raw) as Record<string, unknown> | null;
    const clientId = str(parsed?.client_id);
    const clientSecret = str(parsed?.client_secret);
    const refreshToken = str(parsed?.refresh_token);
    if (!clientId || !clientSecret || !refreshToken) continue;
    const answer = (await rl.question(`Found ${candidate}. Import it? [Y/n] `)).trim().toLowerCase();
    if (answer === 'n' || answer === 'no') continue;
    io.out(`Importing credentials from ${candidate}.`);
    return {
      clientId,
      clientSecret,
      refreshToken,
      loginCustomerId: str(parsed?.login_customer_id) || undefined,
    };
  }
  return undefined;
}

function str(value: unknown): string {
  return value === undefined || value === null ? '' : String(value);
}

function expandHome(p: string): string {
  return p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
}
