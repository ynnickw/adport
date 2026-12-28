import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { AdportError } from '@adport/core';

/** Parse a downloaded OAuth client JSON (client_secret_*.json, "installed" or "web"). */
export function parseClientSecretJson(text: string): { clientId: string; clientSecret: string } {
  const parsed = JSON.parse(text) as {
    installed?: { client_id: string; client_secret: string };
    web?: { client_id: string; client_secret: string };
  };
  const entry = parsed.installed ?? parsed.web;
  if (!entry?.client_id || !entry?.client_secret) {
    throw new AdportError('INVALID_INPUT', 'Not a valid OAuth client JSON (expected "installed" or "web" key).');
  }
  return { clientId: entry.client_id, clientSecret: entry.client_secret };
}

interface LoopbackServer {
  redirectUri: string;
  /** Resolves with the authorization code once Google redirects back. */
  waitForCode: Promise<string>;
  close: () => void;
}

/** Loopback listener for the OAuth redirect, the desktop-app flow's return path. */
export async function startLoopbackServer(
  redirectHostname: '127.0.0.1' | 'localhost' = '127.0.0.1',
  expectedState?: string,
  port = 0,
): Promise<LoopbackServer> {
  let resolveCode!: (code: string) => void;
  let rejectCode!: (err: Error) => void;
  const waitForCode = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const code = url.searchParams.get('code');
    const error = url.searchParams.get('error');
    const state = url.searchParams.get('state');
    if (expectedState && state !== expectedState) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<h2>Authorization failed</h2><p>OAuth state validation failed. Return to the terminal and retry.</p>');
      rejectCode(new AdportError('PROVIDER_ERROR', 'OAuth state validation failed. Retry the connection.'));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      code
        ? '<h2>adport is connected.</h2><p>You can close this tab and return to the terminal.</p>'
        : `<h2>Authorization failed${error ? `: ${escapeHtml(error)}` : ''}</h2><p>Return to the terminal and retry.</p>`,
    );
    if (code) resolveCode(code);
    else if (error) rejectCode(new Error(`OAuth authorization failed: ${error}`));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Loopback server failed to bind');
  return {
    redirectUri: `http://${redirectHostname}:${address.port}`,
    waitForCode,
    close: () => server.close(),
  };
}

export function generatePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function generateOAuthState(): string {
  return randomBytes(32).toString('base64url');
}

export function openInBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '""', `"${url}"`]] // unquoted, cmd ends the address at the first &
        : ['xdg-open', [url]];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: true });
  // Servers and containers often have no browser. The address was printed, so the sign-in can go on.
  child.on('error', () => {});
  child.unref();
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]!);
}
