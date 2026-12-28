import { afterEach, expect, it, vi } from 'vitest';
import { resetEnvForTests } from '@/lib/env';
import { posthogClientMetadata, posthogOAuth, posthogTokens } from '@/lib/connections/platforms/posthog-oauth';
import { GET as metadata } from '@/app/oauth/clients/posthog/route';
import { GET as start } from '@/app/api/oauth/[provider]/start/route';

// OAuth shapes verified 2026-12 against https://posthog.com/docs/api/oauth (CIMD client documents with com.posthog.scopes,
// region authorization servers us/eu.posthog.com, pha_/phr_ tokens) and PostHog's OAuth guide (S256 PKCE, scoped_teams,
// required_access_level, optional refresh-token rotation). All values below are synthetic.
const mocks = vi.hoisted(() => ({ session: vi.fn(), create: vi.fn() }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/repository', () => ({ createOAuthTransaction: mocks.create }));
const organization = 'b4624aa0-9be5-43b8-8171-d13208285e9c';
const token = (extra: Record<string, unknown> = {}) => Response.json({ access_token: 'pha_access', refresh_token: 'phr_refresh', expires_in: 3600,
  token_type: 'Bearer', scope: 'project:read action:read event_definition:read query:read', scoped_teams: [2], ...extra });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetAllMocks(); resetEnvForTests(); });

it('publishes a public CIMD client that asks only for read scopes', async () => {
  vi.stubEnv('ADPORT_CLOUD_BASE_URL', 'https://app.example.test'); resetEnvForTests();
  const document = await metadata().json();
  expect(document).toEqual(posthogClientMetadata());
  expect(document).toMatchObject({ client_id: 'https://app.example.test/oauth/clients/posthog', client_name: 'Adport',
    logo_uri: 'https://app.example.test/icon.svg',
    redirect_uris: ['https://app.example.test/api/oauth/posthog/callback'], token_endpoint_auth_method: 'none',
    'com.posthog': { scopes: ['project:read', 'action:read', 'event_definition:read', 'query:read'] } });
  expect(JSON.stringify(document)).not.toMatch(/write|secret/);
});

it.each(['us', 'eu'] as const)('sends %s consent to that region with PKCE and a forced project choice', region => {
  vi.stubEnv('ADPORT_CLOUD_BASE_URL', 'https://app.example.test'); resetEnvForTests();
  const auth = new URL(posthogOAuth(region).authorizationUrl({ state: 'state', challenge: 'challenge' }));
  expect(auth.origin + auth.pathname).toBe(`https://${region}.posthog.com/oauth/authorize/`);
  expect(Object.fromEntries(auth.searchParams)).toEqual({ client_id: 'https://app.example.test/oauth/clients/posthog',
    redirect_uri: 'https://app.example.test/api/oauth/posthog/callback', response_type: 'code', scope: 'project:read action:read event_definition:read query:read',
    state: 'state', code_challenge: 'challenge', code_challenge_method: 'S256', required_access_level: 'project' });
  expect(() => posthogOAuth().authorizationUrl({ state: 'state', challenge: 'challenge' })).toThrow(/region/);
});

it('requires exactly one region on the start route and binds it to the transaction', async () => {
  vi.stubEnv('ADPORT_CLOUD_BASE_URL', 'https://app.example.test');
  vi.stubEnv('POSTHOG_OAUTH_ENABLED', 'false');
  resetEnvForTests();
  mocks.session.mockResolvedValue({ organizationId: organization, userId: 'user', role: 'admin' });
  const params = { params: Promise.resolve({ provider: 'posthog' }) };
  const request = () => new Request(`https://app.example.test/api/oauth/posthog/start?organization_id=${organization}&posthog_region=eu`);
  expect((await start(request(), params)).status).toBe(503);
  expect(mocks.create).not.toHaveBeenCalled();
  vi.stubEnv('POSTHOG_OAUTH_ENABLED', 'true');
  resetEnvForTests();
  for (const query of ['', '&posthog_region=de', '&posthog_region=us&posthog_region=eu']) {
    const response = await start(new Request(`https://app.example.test/api/oauth/posthog/start?organization_id=${organization}${query}`), params);
    expect(response.status).toBe(400);
  }
  const response = await start(new Request(`https://app.example.test/api/oauth/google/start?organization_id=${organization}&posthog_region=eu`), { params: Promise.resolve({ provider: 'google' }) });
  expect(response.status).toBe(400);
  expect(mocks.create).not.toHaveBeenCalled();
  const ok = await start(request(), params);
  expect(new URL(ok.headers.get('location')!).origin).toBe('https://eu.posthog.com');
  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ provider: 'posthog', posthogRegion: 'eu', organizationId: organization }));
});

it('exchanges the code in the chosen region, keeps the granted projects and verifies them before storing', async () => {
  vi.stubEnv('ADPORT_CLOUD_BASE_URL', 'https://app.example.test'); resetEnvForTests();
  const wire = vi.fn().mockResolvedValueOnce(token()).mockResolvedValueOnce(Response.json({ id: 2, project_id: 2, name: 'Brand', timezone: 'UTC' }));
  vi.stubGlobal('fetch', wire);
  const grant = await posthogOAuth('eu').exchange({ code: 'code', verifier: 'verifier' });
  expect(grant).toMatchObject({ region: 'eu', projectIds: ['2'], accessToken: 'pha_access', refreshToken: 'phr_refresh', grantId: expect.any(String) });
  const [address, init] = wire.mock.calls[0]!;
  expect(address).toBe('https://eu.posthog.com/oauth/token/');
  expect(Object.fromEntries(init.body)).toEqual({ grant_type: 'authorization_code', code: 'code', code_verifier: 'verifier',
    redirect_uri: 'https://app.example.test/api/oauth/posthog/callback', client_id: 'https://app.example.test/oauth/clients/posthog' });
  expect(init.redirect).toBe('error');
  expect(wire.mock.calls[1]![0]).toBe('https://eu.posthog.com/api/projects/2/');
  expect(wire.mock.calls[1]![1].headers.authorization).toBe('Bearer pha_access');
});

it.each([
  [{ scoped_teams: [] }, /at least one PostHog project/],
  [{ scoped_teams: undefined }, /at least one PostHog project/],
  [{ scope: 'project:read query:read' }, /read-only access/],
  [{ scope: 'project:read action:read event_definition:read query:read insight:write' }, /read-only access/],
])('refuses grants without projects or with the wrong scopes (%#)', async (extra, message) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(token(extra)));
  await expect(posthogOAuth('us').exchange({ code: 'code', verifier: 'verifier' })).rejects.toThrow(message);
});

it('refuses a grant when one of its projects is not readable', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/token/') ? token({ scoped_teams: [2, 5] })
    : url.endsWith('/2/') ? Response.json({ id: 2, name: 'Brand' }) : Response.json({ code: 'not_found' }, { status: 404 })));
  await expect(posthogOAuth('us').exchange({ code: 'code', verifier: 'verifier' })).rejects.toThrow(/no project 5/);
});

it('refreshes with rotation in the same region and checks both revocations', async () => {
  const wire = vi.fn().mockResolvedValueOnce(token({ access_token: 'pha_next', refresh_token: 'phr_next' }));
  vi.stubGlobal('fetch', wire);
  await expect(posthogTokens('us', { grant_type: 'refresh_token', refresh_token: 'phr_refresh' })).resolves.toMatchObject({ accessToken: 'pha_next', refreshToken: 'phr_next' });
  expect(wire.mock.calls[0]![0]).toBe('https://us.posthog.com/oauth/token/');
  expect(wire.mock.calls[0]![1].body.get('refresh_token')).toBe('phr_refresh');
  wire.mockResolvedValueOnce(new Response(null, { status: 400 }));
  await expect(posthogTokens('us', { grant_type: 'refresh_token', refresh_token: 'phr_old' })).rejects.toMatchObject({ message: 'PostHog OAuth refresh_token failed (HTTP 400). The sign-in has expired or was revoked. Connect PostHog again.', details: { sign_in_ended: true } });
  wire.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(posthogTokens('us', { grant_type: 'refresh_token', refresh_token: 'phr_old' })).rejects.toThrow('PostHog OAuth refresh_token failed (HTTP 503). Try again later.');
  const grant = { region: 'eu' as const, projectIds: ['2'], scopes: [], grantId: 'g', accessToken: 'pha_access', refreshToken: 'phr_refresh', expiresAt: 1 };
  wire.mockResolvedValueOnce(new Response()).mockResolvedValueOnce(new Response());
  await expect(posthogOAuth().revoke(grant)).resolves.toBe(true);
  expect(wire.mock.calls.slice(-2).map(([url, init]) => [url, init.body.get('token_type_hint')])).toEqual([
    ['https://eu.posthog.com/oauth/revoke/', 'refresh_token'], ['https://eu.posthog.com/oauth/revoke/', 'access_token']]);
  wire.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(posthogOAuth().revoke(grant)).rejects.toThrow(/revocation/);
});
