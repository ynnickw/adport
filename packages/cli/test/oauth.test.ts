import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { buildGoogleAuthUrl, exchangeGoogleCode, GOOGLE_ADS_SCOPE, GOOGLE_DATA_MANAGER_SCOPE } from '@adport/provider-google';
import { buildMicrosoftAuthUrl } from '@adport/provider-microsoft';
import { buildRedditAuthUrl, exchangeRedditCode } from '@adport/provider-reddit';
import { authorizeInBrowser } from '../src/connect/authorize.js';
import {
  generateOAuthState,
  generatePkce,
  openInBrowser,
  parseClientSecretJson,
  startLoopbackServer,
} from '../src/connect/oauth.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

describe('buildGoogleAuthUrl', () => {
  it('requests offline access with the adwords scope', () => {
    const url = new URL(buildGoogleAuthUrl('my-client', 'http://127.0.0.1:1234', 'challenge', 'state', [GOOGLE_ADS_SCOPE]));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/adwords');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:1234');
    expect(url.searchParams.get('code_challenge')).toBe('challenge');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe('state');
  });
  it('adds Data Manager only with the explicit opt-in while preserving PKCE and offline access', () => {
    const url = new URL(buildGoogleAuthUrl('client', 'http://127.0.0.1:1234', 'challenge', 'state', [GOOGLE_ADS_SCOPE, GOOGLE_DATA_MANAGER_SCOPE]));
    expect(url.searchParams.get('scope')?.split(' ')).toEqual(['https://www.googleapis.com/auth/adwords', 'https://www.googleapis.com/auth/datamanager']);
    expect(url.searchParams.get('code_challenge')).toBe('challenge');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('include_granted_scopes')).toBe('false');
  });
});

describe('parseClientSecretJson', () => {
  it('parses installed-app client JSON', () => {
    const parsed = parseClientSecretJson(
      JSON.stringify({ installed: { client_id: 'id', client_secret: 'secret' } }),
    );
    expect(parsed).toEqual({ clientId: 'id', clientSecret: 'secret' });
  });
  it('rejects unrelated JSON', () => {
    expect(() => parseClientSecretJson('{}')).toThrow(/OAuth client JSON/);
  });
});

describe('exchangeGoogleCode', () => {
  it('posts the authorization code and returns tokens', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('grant_type')).toBe('authorization_code');
      expect(body.get('code')).toBe('the-code');
      expect(body.get('code_verifier')).toBe('verifier');
      return new Response(JSON.stringify({ refresh_token: 'rt', access_token: 'at' }));
    });
    const tokens = await exchangeGoogleCode(
      {
        clientId: 'id',
        clientSecret: 'secret',
        code: 'the-code',
        redirectUri: 'http://127.0.0.1:9',
        codeVerifier: 'verifier',
      },
      fetchImpl as unknown as typeof fetch,
    );
    expect(tokens).toEqual({ refreshToken: 'rt', accessToken: 'at', scopes: [] });
  });

  it('fails clearly when no refresh token comes back', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ access_token: 'at' })));
    await expect(
      exchangeGoogleCode(
        { clientId: 'id', clientSecret: 'secret', code: 'c', redirectUri: 'r', codeVerifier: 'v' },
        fetchImpl as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/refresh_token/);
  });
});

describe('startLoopbackServer', () => {
  it('can advertise localhost for providers that require the registered loopback host', async () => {
    const server = await startLoopbackServer('localhost');
    expect(new URL(server.redirectUri).hostname).toBe('localhost');
    server.close();
  });

  it('accepts the matching OAuth state', async () => {
    const server = await startLoopbackServer('127.0.0.1', 'expected');
    const response = await fetch(`${server.redirectUri}/?code=abc123&state=expected`);
    expect(response.status).toBe(200);
    await expect(server.waitForCode).resolves.toBe('abc123');
    server.close();
  });

  it('rejects a mismatched OAuth state', async () => {
    const server = await startLoopbackServer('127.0.0.1', 'expected');
    const codeResult = server.waitForCode.catch((error: unknown) => error);
    const response = await fetch(`${server.redirectUri}/?code=abc123&state=wrong`);
    expect(response.status).toBe(400);
    await expect(codeResult).resolves.toMatchObject({ message: expect.stringMatching(/state validation failed/) });
    server.close();
  });
});

describe('openInBrowser', () => {
  const url = 'https://provider.example/authorize?client_id=client&state=state';
  it.each([
    ['darwin', 'open', [url]],
    ['win32', 'cmd', ['/c', 'start', '""', `"${url}"`]],
    ['linux', 'xdg-open', [url]],
  ])('passes the whole address on %s and survives a missing opener', (platform, command, args) => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    vi.mocked(spawn).mockReturnValueOnce(child as never);
    vi.stubGlobal('process', { ...process, platform });
    try {
      openInBrowser(url);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(spawn).toHaveBeenLastCalledWith(command, args, expect.objectContaining({ windowsVerbatimArguments: true }));
    expect(() => child.emit('error', new Error(`spawn ${command} ENOENT`))).not.toThrow();
  });
});

describe('authorizeInBrowser', () => {
  let redirectUri: string;
  const authorize = (onUrl: (state: string) => void) => authorizeInBrowser({
    platform: 'Test',
    prompt: 'Authorize',
    openBrowser: false,
    io: { out: vi.fn(), err: vi.fn() },
    authUrl: (state, uri) => {
      redirectUri = uri;
      onUrl(state);
      return 'https://provider.example/authorize';
    },
    exchange: async (code, uri) => ({ code, uri }),
  });

  it('exchanges the code returned with its own state and stops listening', async () => {
    const result = await authorize((state) => { void fetch(`${redirectUri}/?code=abc123&state=${state}`); });
    expect(result).toEqual({ code: 'abc123', uri: redirectUri });
    await expect(fetch(redirectUri)).rejects.toThrow();
  });

  it('gives up after five minutes without an answer and stops listening', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const failure = expect(authorize(() => {})).rejects.toThrow('Test authorization timed out after five minutes.');
      await vi.waitUntil(() => vi.getTimerCount() === 1);
      await vi.advanceTimersByTimeAsync(300_000);
      await failure;
    } finally {
      vi.useRealTimers();
    }
    await expect(fetch(redirectUri)).rejects.toThrow();
  });
});

describe('OAuth security parameters', () => {
  it('generates PKCE and state values and includes them in Microsoft authorization', () => {
    const pkce = generatePkce();
    const state = generateOAuthState();
    expect(pkce.verifier.length).toBeGreaterThan(32);
    expect(pkce.challenge).not.toBe(pkce.verifier);
    expect(state.length).toBeGreaterThan(32);

    const url = new URL(buildMicrosoftAuthUrl({ clientId: 'client', redirectUri: 'http://localhost:1234', codeChallenge: pkce.challenge, state, prompt: 'login' }));
    expect(url.searchParams.get('code_challenge')).toBe(pkce.challenge);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe(state);
  });
});

describe('Reddit OAuth', () => {
  it('requests permanent read/edit/deletion access with state', () => {
    const url = new URL(buildRedditAuthUrl('reddit-client', 'http://localhost:53682', 'reddit-state'));
    expect(url.origin + url.pathname).toBe('https://www.reddit.com/api/v1/authorize');
    expect(url.searchParams.get('duration')).toBe('permanent');
    expect(url.searchParams.get('scope')).toBe('adsread,adsedit,adsdatadeletion');
    expect(url.searchParams.get('state')).toBe('reddit-state');
  });
  it('refuses a Reddit grant without adsconversions when conversions were requested', async () => {
    const fetchImpl = (async () => Response.json({ refresh_token: 'refresh', scope: 'adsread adsedit adsdatadeletion' })) as unknown as typeof fetch;
    const input = { clientId: 'c', clientSecret: 's', code: 'code', redirectUri: 'http://localhost:53682', userAgent: 'ua' };
    await expect(exchangeRedditCode({ ...input, conversions: true }, fetchImpl)).rejects.toThrow('did not grant adsconversions');
    await expect(exchangeRedditCode(input, fetchImpl)).resolves.toEqual({ refreshToken: 'refresh' });
  });
  it('adds adsconversions to the Reddit authorization only when requested', () => {
    const url = new URL(buildRedditAuthUrl('client', 'http://localhost:53682', 'state', true));
    expect(url.searchParams.get('scope')).toBe('adsread,adsedit,adsdatadeletion,adsconversions');
  });
  it('does not expose Reddit token response bodies on a failed exchange', async () => {
    const input = { clientId: 'client', clientSecret: 'secret', code: 'code', redirectUri: 'http://localhost:53682', userAgent: 'adport-test' };
    const fetchImpl = vi.fn(async () => Response.json({ error: 'invalid_grant', message: 'echoed secret', refresh_token: 'sensitive-refresh' }, { status: 400 })) as unknown as typeof fetch;
    const error: unknown = await exchangeRedditCode(input, fetchImpl).catch(error => error);
    expect(error).toBeInstanceOf(Error);
    expect(JSON.stringify(error)).not.toContain('sensitive-refresh');
    expect((error as Error).message).not.toContain('echoed secret');
  });


  it('exchanges the code using Basic auth, exact redirect URI, and User-Agent', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({
        authorization: `Basic ${Buffer.from('client:secret').toString('base64')}`,
        'user-agent': 'desktop:adport:v0.3.0 (by /u/test)',
      });
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('code')).toBe('reddit-code');
      expect(body.get('redirect_uri')).toBe('http://localhost:53682');
      return new Response(JSON.stringify({ refresh_token: 'reddit-refresh', access_token: 'at' }));
    });
    await expect(exchangeRedditCode({
      clientId: 'client', clientSecret: 'secret', code: 'reddit-code#_',
      redirectUri: 'http://localhost:53682', userAgent: 'desktop:adport:v0.3.0 (by /u/test)',
    }, fetchImpl as unknown as typeof fetch)).resolves.toEqual({ refreshToken: 'reddit-refresh' });
  });
});
