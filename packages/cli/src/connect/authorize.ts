import { AdportError } from '@adport/core';
import type { ProgramIO } from '../program.js';
import { generateOAuthState, openInBrowser, startLoopbackServer } from './oauth.js';

type LoopbackHostname = '127.0.0.1' | 'localhost';

/** Validate a callback the user registered on their own app before listening on it. */
export function parseLocalRedirect(
  redirectUri: string,
  message: string,
  hostnames: readonly LoopbackHostname[] = ['127.0.0.1', 'localhost'],
): { hostname: LoopbackHostname; port: number } {
  const url = new URL(redirectUri);
  const hostname = hostnames.find((allowed) => allowed === url.hostname);
  if (url.protocol !== 'http:' || !hostname || !url.port || url.username || url.password || url.search || url.hash) {
    throw new AdportError('INVALID_INPUT', message);
  }
  return { hostname, port: Number(url.port) };
}

/** An environment app goes before the stored one, and a stored secret is only used for its own client ID. */
export function resolveOAuthApp(prefix: string, typedClientId: string, stored: Record<string, string> | undefined): { clientId: string; clientSecret: string } {
  const environmentId = process.env[`${prefix}_CLIENT_ID`];
  const environmentSecret = process.env[`${prefix}_CLIENT_SECRET`];
  const clientId = typedClientId.trim() || environmentId || stored?.client_id || '';
  const storedSecret = stored?.client_id === clientId ? stored.client_secret : undefined;
  // With another client ID in the environment, its secret most likely belongs to that app.
  const otherApp = environmentId && environmentId !== clientId;
  return { clientId, clientSecret: (otherApp ? storedSecret || environmentSecret : environmentSecret || storedSecret) || '' };
}

/** Run one browser consent: listen on the loopback address, show the URL, exchange the returned code. */
export async function authorizeInBrowser<T>(input: {
  platform: string;
  prompt: string;
  openBrowser: boolean;
  io: ProgramIO;
  redirect?: { hostname: LoopbackHostname; port?: number };
  authUrl: (state: string, redirectUri: string) => string;
  exchange: (code: string, redirectUri: string) => Promise<T>;
}): Promise<T> {
  const state = generateOAuthState();
  const loopback = await startLoopbackServer(input.redirect?.hostname, state, input.redirect?.port);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const authUrl = input.authUrl(state, loopback.redirectUri);
    input.io.out(`${input.prompt}:\n  ${authUrl}`);
    if (input.openBrowser) openInBrowser(authUrl);
    const code = await Promise.race([
      loopback.waitForCode,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error(`${input.platform} authorization timed out after five minutes.`)), 300_000);
      }),
    ]);
    return await input.exchange(code, loopback.redirectUri);
  } finally {
    clearTimeout(timeout);
    loopback.close();
  }
}
