import { createHash, generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hydrateApple, hydrateMicrosoft, hydrateReddit, hydrateTikTok, oauthAdapter, oauthAvailability, oauthRedirectUri } from '@/lib/connections/provider-oauth';
import { appleUserDigest } from '@/lib/connections/platforms/apple-shared-login';
import { createPkce } from '@/lib/connections/platforms/google-oauth';
import { resetEnvForTests } from '@/lib/env';
import { credentialSubjectDigest, OAUTH_PROVIDERS } from '@/lib/types';

const { privateKey: applePrivateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

const APP_ENV: Record<string, string> = {
  POSTHOG_OAUTH_ENABLED: 'true',
  GOOGLE_ADS_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
  GOOGLE_ADS_CLIENT_SECRET: 'test-client-secret',
  META_APP_ID: '1234567890',
  META_APP_SECRET: 'meta-app-secret',
  META_LOGIN_CONFIG_ID: '9876543210',
  TIKTOK_APP_ID: '7000000000',
  TIKTOK_APP_SECRET: 'tiktok-app-secret',
  MICROSOFT_ADS_CLIENT_ID: 'ms-client-id-0000',
  MICROSOFT_ADS_CLIENT_SECRET: 'ms-client-secret',
  MICROSOFT_ADS_DEVELOPER_TOKEN: 'ms-developer-token',
  REDDIT_CLIENT_ID: 'reddit-client',
  REDDIT_CLIENT_SECRET: 'reddit-client-secret',
  REDDIT_USER_AGENT: 'web:cloud.adport:v1 (by /u/adport)',
  APPLE_ADS_CLIENT_ID: 'SEARCHADS.11111111-2222-3333-4444-555555555555',
  APPLE_ADS_TEAM_ID: 'SEARCHADS.aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  APPLE_ADS_KEY_ID: '12345678-90ab-4cde-8f01-234567890abc',
  APPLE_ADS_PRIVATE_KEY: applePrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};

const BASE = (process.env.ADPORT_CLOUD_BASE_URL ?? 'https://app.adport.test').replace(/\/$/, '');

describe('hosted provider OAuth broker', () => {
  beforeEach(() => {
    for (const key of Object.keys(APP_ENV)) delete process.env[key];
    resetEnvForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('reports every provider as unavailable until its Adport-owned application is configured', () => {
    expect(oauthAvailability()).toEqual({ gravity: true, matomo: true, posthog: false, gtm: false, ga4: false, gsc: false, google: false, meta: false, tiktok: false, microsoft: false, reddit: false, apple: false, snapchat: false, spotify: false, pinterest: false, linkedin: false, x: false, ebay: false });
    Object.assign(process.env, APP_ENV);
    resetEnvForTests();
    expect(oauthAvailability()).toEqual({ gravity: true, matomo: true, posthog: true, ga4: true, gsc: true, gtm: true, google: true, meta: true, tiktok: true, microsoft: true, reddit: true, apple: true, snapchat: false, spotify: false, pinterest: false, linkedin: false, x: false, ebay: false });
  });

  it('routes every provider callback through the hosted broker path', () => {
    for (const provider of OAUTH_PROVIDERS) {
      expect(oauthRedirectUri(provider)).toBe(`${BASE}/api/oauth/${provider}/callback`);
    }
  });

  it('builds provider consent URLs with the state and, where supported, PKCE', () => {
    Object.assign(process.env, APP_ENV);
    resetEnvForTests();
    const input = { state: 'state-value', challenge: 'challenge-value' };

    const meta = new URL(oauthAdapter('meta').authorizationUrl(input));
    expect(meta.hostname).toBe('www.facebook.com');
    expect(meta.pathname.endsWith('/dialog/oauth')).toBe(true);
    expect(meta.searchParams.get('client_id')).toBe('1234567890');
    expect(meta.searchParams.get('config_id')).toBe('9876543210');
    expect(meta.searchParams.get('override_default_response_type')).toBe('true');
    expect(meta.searchParams.has('scope')).toBe(false);
    expect(meta.searchParams.get('redirect_uri')).toBe(`${BASE}/api/oauth/meta/callback`);
    expect(meta.searchParams.get('state')).toBe('state-value');
    expect(meta.searchParams.has('client_secret')).toBe(false);

    const tiktok = new URL(oauthAdapter('tiktok').authorizationUrl(input));
    expect(tiktok.origin + tiktok.pathname).toBe('https://business-api.tiktok.com/portal/auth');
    expect(tiktok.searchParams.get('app_id')).toBe('7000000000');
    expect(tiktok.searchParams.get('redirect_uri')).toBe(`${BASE}/api/oauth/tiktok/callback`);
    expect(oauthAdapter('tiktok').codeParam).toBe('auth_code');

    const microsoft = new URL(oauthAdapter('microsoft').authorizationUrl(input));
    expect(microsoft.origin + microsoft.pathname).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    expect(microsoft.searchParams.get('scope')).toBe('https://ads.microsoft.com/msads.manage offline_access');
    expect(microsoft.searchParams.get('code_challenge')).toBe('challenge-value');
    expect(microsoft.searchParams.get('code_challenge_method')).toBe('S256');

    const reddit = new URL(oauthAdapter('reddit').authorizationUrl(input));
    expect(reddit.origin + reddit.pathname).toBe('https://www.reddit.com/api/v1/authorize');
    expect(reddit.searchParams.get('duration')).toBe('permanent');
    expect(reddit.searchParams.get('scope')).toBe('adsread,adsedit,adsdatadeletion');
    expect(reddit.searchParams.get('client_id')).toBe('reddit-client');
    const conversions = oauthAdapter('reddit', { redditConversions: true });
    expect(conversions.scopes).toEqual(['adsread', 'adsedit', 'adsdatadeletion', 'adsconversions']);
    expect(new URL(conversions.authorizationUrl(input)).searchParams.get('scope')).toBe('adsread,adsedit,adsdatadeletion,adsconversions');
    expect(oauthAdapter('reddit').scopes).not.toContain('adsconversions');
    expect(() => oauthAdapter('google', { redditConversions: true })).toThrow('only for Reddit');

    const google = new URL(oauthAdapter('google').authorizationUrl(input));
    expect(google.origin + google.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(google.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/adwords');
    expect(google.searchParams.get('code_challenge')).toBe('challenge-value');
    expect(google.searchParams.get('access_type')).toBe('offline');
    expect(google.searchParams.get('prompt')).toBe('consent');

    const apple = new URL(oauthAdapter('apple').authorizationUrl(input));
    expect(apple.origin + apple.pathname).toBe('https://appleid.apple.com/auth/oauth2/v2/authorize');
    expect(apple.searchParams.get('response_type')).toBe('code');
    expect(apple.searchParams.get('client_id')).toBe(APP_ENV.APPLE_ADS_CLIENT_ID);
    expect(apple.searchParams.get('redirect_uri')).toBe(`${BASE}/api/oauth/apple/callback`);
    expect(apple.searchParams.get('scope')).toBe('searchads');
    expect(apple.searchParams.get('state')).toBe('state-value');
    expect(apple.searchParams.has('client_secret')).toBe(false);
  });

  it('derives the PKCE challenge from the verifier with SHA-256', () => {
    const { verifier, challenge } = createPkce();
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
  });

  it('refuses to build a consent URL when the application is not configured', () => {
    expect(() => oauthAdapter('meta').authorizationUrl({ state: 's', challenge: 'c' })).toThrow(/META_APP_ID/);
    expect(() => oauthAdapter('reddit').authorizationUrl({ state: 's', challenge: 'c' })).toThrow(/REDDIT_CLIENT_ID/);
  });

  it('requests Data Manager only for explicit Google authorization and refuses an unconfirmed grant before persistence', async () => {
    Object.assign(process.env, APP_ENV); resetEnvForTests();
    const adapter = oauthAdapter('google', { googleDataManager: true });
    const url = new URL(adapter.authorizationUrl({ state: 'bound-state', challenge: 'pkce' }));
    expect(url.searchParams.get('scope')?.split(' ')).toEqual(['https://www.googleapis.com/auth/adwords', 'https://www.googleapis.com/auth/datamanager']);
    expect(url.searchParams.get('include_granted_scopes')).toBe('false');
    expect(() => oauthAdapter('meta', { googleDataManager: true })).toThrow('only for Google');
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ access_token: 'access', refresh_token: 'refresh', scope: 'https://www.googleapis.com/auth/adwords' }));
    await expect(adapter.exchange({ code: 'code', verifier: 'verifier' })).rejects.toThrow('previous connection was preserved');
    request.mockResolvedValueOnce(Response.json({ access_token: 'access', refresh_token: 'refresh', scope: adapter.scopes.join(' ') }));
    expect(await adapter.exchange({ code: 'code', verifier: 'verifier' })).toEqual({ refreshToken: 'refresh' });
    expect(request).toHaveBeenCalledTimes(2);
  });



  it.each([
    ['public Pins', { pinterestPinManagement: true }, {}, ['boards:read', 'boards:write', 'pins:read', 'pins:write', 'user_accounts:read']],
    ['secret Pins', { pinterestSecretPins: true }, { pinterestPinManagement: true }, ['boards:read_secret', 'boards:write_secret', 'pins:read_secret', 'pins:write_secret']],
    ['catalogs', { pinterestSecretPins: true, pinterestCatalogManagement: true }, { pinterestSecretPins: true }, ['catalogs:read', 'catalogs:write']],
  ])('adds Pinterest access to %s only on request and verifies the grant', async (_name, options, narrowerOptions, added) => {
    vi.stubEnv('PINTEREST_CLIENT_ID', 'pinterest-client'); vi.stubEnv('PINTEREST_CLIENT_SECRET', 'pinterest-secret'); vi.stubEnv('PINTEREST_OAUTH_ENABLED', 'true'); resetEnvForTests();
    const input = { state: 'bound-state', challenge: 'unused' };
    expect(new URL(oauthAdapter('pinterest').authorizationUrl(input)).searchParams.get('scope')).toBe('ads:read,ads:write');
    const narrower = oauthAdapter('pinterest', narrowerOptions), adapter = oauthAdapter('pinterest', options);
    expect(adapter.scopes).toEqual([...narrower.scopes, ...added]);
    expect(new URL(adapter.authorizationUrl(input)).searchParams.get('scope')?.split(',')).toEqual(adapter.scopes);
    expect(() => oauthAdapter('meta', options)).toThrow('only for Pinterest');
    expect(() => oauthAdapter('pinterest', { ...options, googleDataManager: true })).toThrow('only for Pinterest');
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ access_token: 'access', expires_in: 3600, refresh_token: 'refresh', scope: narrower.scopes.join(' ') }));
    await expect(adapter.exchange({ code: 'code', verifier: 'unused' })).rejects.toThrow('previous connection was preserved');
    request.mockResolvedValueOnce(Response.json({ access_token: 'access', expires_in: 3600, refresh_token: 'refresh', scope: adapter.scopes.join(' ') }));
    expect(await adapter.exchange({ code: 'code', verifier: 'unused' })).toEqual({ refreshToken: 'refresh' });
  });

  it('injects the Adport-owned application identity into tenant grants at runtime', () => {
    Object.assign(process.env, APP_ENV);
    resetEnvForTests();
    expect(hydrateTikTok({ accessToken: 'grant' })).toEqual({ accessToken: 'grant', appId: '7000000000', secret: 'tiktok-app-secret', sandbox: undefined });
    expect(hydrateMicrosoft({ refreshToken: 'grant' })).toMatchObject({ refreshToken: 'grant', clientId: 'ms-client-id-0000', clientSecret: 'ms-client-secret', developerToken: 'ms-developer-token' });
    expect(hydrateReddit({ refreshToken: 'grant' })).toEqual({ refreshToken: 'grant', clientId: 'reddit-client', clientSecret: 'reddit-client-secret', userAgent: 'web:cloud.adport:v1 (by /u/adport)' });
    expect(hydrateApple({ refreshToken: 'apple-grant' })).toMatchObject({
      clientId: APP_ENV.APPLE_ADS_CLIENT_ID,
      teamId: APP_ENV.APPLE_ADS_TEAM_ID,
      keyId: APP_ENV.APPLE_ADS_KEY_ID,
      refreshToken: 'apple-grant',
    });
    // Legacy tenant-supplied application fields keep precedence.
    expect(hydrateReddit({ refreshToken: 'grant', clientId: 'own', clientSecret: 'own-secret', userAgent: 'own-agent' })).toEqual({ refreshToken: 'grant', clientId: 'own', clientSecret: 'own-secret', userAgent: 'own-agent' });
  });

  it('exchanges an Apple authorization code for a tenant refresh token', async () => {
    Object.assign(process.env, APP_ENV);
    resetEnvForTests();
    // GET /v1/me answered with this shape on 2026-12-23.
    const fetchMock = vi.fn(async (url: string) => Response.json(url.endsWith('/v1/me')
      ? { result: { userId: 3962840, orgId: 27154130 } }
      : { access_token: 'apple-access', refresh_token: 'apple-refresh', token_type: 'Bearer', expires_in: 3600 }));
    vi.stubGlobal('fetch', fetchMock);

    const credential = await oauthAdapter('apple').exchange({ code: 'apple-code', verifier: 'unused' });
    expect(credential).toEqual({ refreshToken: 'apple-refresh', userDigest: appleUserDigest(3962840) });
    expect(credentialSubjectDigest('apple', credential)).toMatch(/^[0-9a-f]{64}$/);
    expect(hydrateApple(credential)).not.toHaveProperty('userDigest');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = new URLSearchParams(String(init.body));
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('client_id')).toBe(APP_ENV.APPLE_ADS_CLIENT_ID);
    expect(body.get('redirect_uri')).toBe(`${BASE}/api/oauth/apple/callback`);
    expect(body.get('code')).toBe('apple-code');
    expect(body.get('client_secret')).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  });

  it.each(['google', 'ga4', 'gsc', 'gtm', 'meta', 'tiktok', 'microsoft', 'reddit', 'apple'] as const)('gives up on a silent %s sign-in service', async provider => {
    Object.assign(process.env, APP_ENV);
    resetEnvForTests();
    const fetchMock = vi.fn(async (..._request: [string, RequestInit]) => Response.json({}));
    vi.stubGlobal('fetch', fetchMock);
    await expect(oauthAdapter(provider).exchange({ code: 'code', verifier: 'pkce' })).rejects.toThrow();
    expect(fetchMock.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
  });

  it('exchanges Microsoft and Reddit codes as confidential clients', async () => {
    Object.assign(process.env, APP_ENV);
    resetEnvForTests();
    const fetchMock = vi.fn(async (..._request: [string, RequestInit]) => Response.json({ access_token: 'access', refresh_token: 'refresh' }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await oauthAdapter('microsoft').exchange({ code: 'ms-code', verifier: 'pkce' })).toMatchObject({ refreshToken: 'refresh', grantId: expect.any(String) });
    expect(await oauthAdapter('reddit').exchange({ code: 'reddit-code#_', verifier: 'unused' })).toEqual({ refreshToken: 'refresh' });
    const [[microsoftUrl, microsoft], [redditUrl, reddit]] = fetchMock.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect(microsoftUrl).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/token');
    expect(Object.fromEntries(microsoft.body as URLSearchParams)).toEqual({
      client_id: 'ms-client-id-0000', client_secret: 'ms-client-secret', scope: 'https://ads.microsoft.com/msads.manage offline_access',
      code: 'ms-code', redirect_uri: `${BASE}/api/oauth/microsoft/callback`, grant_type: 'authorization_code', code_verifier: 'pkce',
    });
    expect(redditUrl).toBe('https://www.reddit.com/api/v1/access_token');
    expect(reddit.headers).toMatchObject({
      authorization: `Basic ${Buffer.from('reddit-client:reddit-client-secret').toString('base64')}`, 'user-agent': 'web:cloud.adport:v1 (by /u/adport)',
    });
    expect(Object.fromEntries(reddit.body as URLSearchParams)).toEqual({ grant_type: 'authorization_code', code: 'reddit-code', redirect_uri: `${BASE}/api/oauth/reddit/callback` });
  });

  it('keeps the TikTok grant when provider-side revocation fails', async () => {
    Object.assign(process.env, APP_ENV);
    resetEnvForTests();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 50002 }), { status: 502 })));

    await expect(oauthAdapter('tiktok').revoke({ accessToken: 'tenant-grant' })).rejects.toThrow(/TikTok token revocation failed/);
  });

  it.each([40102, 40105])('counts TikTok code %s as revoked, because the token no longer works', async code => {
    Object.assign(process.env, APP_ENV);
    resetEnvForTests();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code })));

    await expect(oauthAdapter('tiktok').revoke({ accessToken: 'tenant-grant' })).resolves.toBe(true);
  });
});
