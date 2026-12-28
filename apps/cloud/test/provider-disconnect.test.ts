import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvForTests } from '@/lib/env';
import { OAUTH_PROVIDERS, type OAuthProvider } from '@/lib/types';

const mocks = vi.hoisted(() => ({ query: vi.fn(), load: vi.fn(), remove: vi.fn(), audit: vi.fn(), fetch: vi.fn() }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: async () => ({ organizationId: 'project', userId: 'owner', role: 'owner', scopes: [] }) }));
vi.mock('@/lib/db', () => ({ db: () => mocks.query }));
vi.mock('@/lib/repository', () => ({ loadProviderCredential: mocks.load, removeProviderConnection: mocks.remove, recordAudit: mocks.audit }));
vi.mock('@/lib/connections/hosted-grant', async original => ({
  ...await original<typeof import('@/lib/connections/hosted-grant')>(),
  disconnectHostedConnection: async (_project: string, _provider: string, stored: unknown, revoke?: (grant: unknown) => Promise<boolean>) => {
    const revoked = revoke ? await revoke(stored) : false;
    mocks.remove();
    return revoked;
  },
}));
import { DELETE } from '@/app/api/connections/[provider]/route';

const APP_ENV = {
  GOOGLE_ADS_CLIENT_ID: 'google-client', GOOGLE_ADS_CLIENT_SECRET: 'google-secret', GOOGLE_ADS_DEVELOPER_TOKEN: 'google-developer',
  META_APP_ID: 'meta-app', META_APP_SECRET: 'meta-secret', META_LOGIN_CONFIG_ID: 'meta-config',
  TIKTOK_APP_ID: 'tiktok-app', TIKTOK_APP_SECRET: 'tiktok-secret',
  REDDIT_CLIENT_ID: 'reddit-client', REDDIT_CLIENT_SECRET: 'reddit-secret', REDDIT_USER_AGENT: 'web:dev.adport:v1 (by /u/adport)',
  X_OAUTH_ENABLED: 'true', X_CONSUMER_KEY: 'x-key', X_CONSUMER_SECRET: 'x-secret', POSTHOG_OAUTH_ENABLED: 'true',
};
/** Platforms that Adport can ask to withdraw the access. The user does it on the other platforms. */
const revocable: OAuthProvider[] = ['gravity', 'posthog', 'google', 'meta', 'tiktok', 'reddit', 'x'];
const stored = { connectionId: 'connection', refreshToken: 'refresh', accessToken: 'access', accessTokenSecret: 'secret', grantId: 'grant', region: 'eu', scopes: [], userDigest: 'digest' };
const disconnect = (provider: string) => DELETE(
  new Request(`https://app.adport.test/api/connections/${provider}?organization_id=11111111-1111-4111-8111-111111111111`, { method: 'DELETE' }),
  { params: Promise.resolve({ provider }) },
);
const otherConnections = (rows: unknown[]) => mocks.query.mockImplementation(async () => rows);

beforeEach(() => {
  vi.resetAllMocks();
  for (const [key, value] of Object.entries(APP_ENV)) vi.stubEnv(key, value);
  resetEnvForTests();
  vi.stubGlobal('fetch', mocks.fetch);
  mocks.load.mockResolvedValue(stored);
  mocks.remove.mockResolvedValue(true);
  mocks.fetch.mockImplementation(async () => Response.json({ code: 0, access_token: 'access' }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvForTests();
});

describe('disconnecting one of several projects', () => {
  it.each(OAUTH_PROVIDERS)('keeps the %s access of other connections with the same login', async provider => {
    otherConnections([{}]);
    const response = await disconnect(provider);
    expect(await response.json()).toEqual({ disconnected: true, providerRevocationRequired: false, sharedLogin: true });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.remove).toHaveBeenCalledOnce();
  });

  it.each(OAUTH_PROVIDERS)('withdraws the %s access with the last connection where the platform allows it', async provider => {
    otherConnections([]);
    const response = await disconnect(provider);
    const revokes = revocable.includes(provider);
    expect(await response.json()).toEqual({ disconnected: true, providerRevocationRequired: !revokes, sharedLogin: false });
    expect(mocks.fetch.mock.calls.length > 0).toBe(revokes);
    for (const [, init] of mocks.fetch.mock.calls) expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(mocks.remove).toHaveBeenCalledOnce();
  });

  it.each([
    ['x', () => Response.json({ errors: [{ code: 89, message: 'Invalid or expired token.' }] }, { status: 401 })],
    ['tiktok', () => Response.json({ code: 40105 })],
  ] as const)('disconnects %s after the user removed the access there', async (provider, answer) => {
    otherConnections([]);
    mocks.fetch.mockImplementation(async () => answer());
    expect((await disconnect(provider)).status).toBe(200);
    expect(mocks.remove).toHaveBeenCalledOnce();
  });

  it('keeps the credential for a retry when the platform does not confirm', async () => {
    otherConnections([]);
    mocks.fetch.mockImplementation(async () => new Response('', { status: 503 }));
    for (const provider of revocable) {
      const response = await disconnect(provider);
      expect(response.status, provider).toBe(502);
      expect((await response.json()).error).toContain('did not confirm that access was revoked');
    }
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
