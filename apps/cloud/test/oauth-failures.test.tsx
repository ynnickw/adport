import { POST as revoke } from '@/app/oauth/revoke/route';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { POST } from '@/app/oauth/token/route';
import { POST as consent } from '@/app/oauth/authorize/consent/route';
import { POST as register } from '@/app/oauth/register/route';
import Authorize from '@/app/oauth/authorize/page';
import { OAuthGrantError, mcpResourceUrl } from '@/lib/mcp/oauth';

const mocks = vi.hoisted(() => ({ revoke: vi.fn(), exchange: vi.fn(), client: vi.fn(), limit: vi.fn(), register: vi.fn() }));
vi.mock('@/lib/repository', () => ({ enforceRateLimit: mocks.limit }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: vi.fn() }));
vi.mock('@/lib/mcp/oauth-repository', () => ({ revokeMcpOAuthToken: mocks.revoke, getMcpOAuthClient: mocks.client, exchangeMcpRefreshToken: mocks.exchange, registerMcpOAuthClient: mocks.register }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'fixture' } } }) } }) }));
vi.mock('@/lib/organizations/workspaces', () => ({ listProjectAccess: async () => [] }));
vi.mock('@/lib/assistants/tool-catalog', () => ({ connectedCatalogProviders: async () => ({}), saveToolSelection: vi.fn() }));
vi.mock('@/components/ui/ui', () => ({ AuthFrame: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/app/oauth/authorize/consent-view', () => ({ ConsentView: () => <div>Consent</div> }));

const outage = (code: string) => Object.assign(new Error('private database details'), { code });
const client = { clientId: 'client', redirectUris: ['https://example.test/callback'] };
const request = () => new Request('https://app.adport.test/oauth/token', { method: 'POST',
  body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'fixture', client_id: 'client', resource: mcpResourceUrl() }) });
it('keeps a token service outage distinct from an invalid grant', async () => {
  mocks.client.mockResolvedValue(client);
  mocks.exchange.mockRejectedValueOnce(Object.assign(new Error('private postgres details'), { code: 'QUERY_TIMEOUT' }));
  const response = await POST(request());
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain('private postgres details');
});
it('handles a user without project membership before showing consent', async () => {
  mocks.client.mockResolvedValue(client);
  const html = renderToStaticMarkup(await Authorize({ searchParams: Promise.resolve({
    response_type: 'code', client_id: client.clientId, redirect_uri: client.redirectUris[0]!,
    resource: mcpResourceUrl(), code_challenge: 'A'.repeat(43), code_challenge_method: 'S256', state: 'fixture-state',
  }) }));
  expect(html).toMatch(/invitation/i);
  expect(html).not.toContain('Consent');
});

it('keeps the reason for refresh rejection private', async () => {
  mocks.client.mockResolvedValue(client);
  mocks.exchange.mockRejectedValueOnce(new OAuthGrantError('Invalid grant.', 'rotated'));
  const response = await POST(request());
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'invalid_grant', error_description: 'Invalid grant.' });
});

it('does not disclose an unexpected client lookup failure', async () => {
  mocks.client.mockRejectedValueOnce(new Error('private backend details'));
  const response = await POST(request());
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain('private backend details');
});

it('returns a retryable response when revocation cannot be confirmed', async () => {
  mocks.client.mockResolvedValue(client);
  mocks.revoke.mockRejectedValueOnce(Object.assign(new Error('private database details'), { code: 'QUERY_TIMEOUT' }));
  const response = await revoke(new Request('https://app.adport.test/oauth/revoke', {
    method: 'POST', body: new URLSearchParams({ client_id: 'client', token: 'fixture' }),
  }));
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain('private database details');
});

const registration = (body: string) => register(new Request('https://app.adport.test/oauth/register', { method: 'POST', body }));
const registrable = JSON.stringify({ client_name: 'Claude', redirect_uris: client.redirectUris });

it.each([
  ['registration', () => { mocks.limit.mockRejectedValueOnce(outage('ECONNREFUSED')); return registration(registrable); }, 503, 'temporarily_unavailable'],
  ['registration', () => { mocks.limit.mockResolvedValueOnce(true); mocks.register.mockRejectedValueOnce(outage('23505')); return registration(registrable); }, 500, 'server_error'],
  ['consent', () => { mocks.client.mockRejectedValueOnce(outage('ECONNREFUSED')); return consent(new Request('https://app.adport.test/oauth/authorize/consent', {
    method: 'POST', headers: { origin: 'https://app.adport.test' }, body: new URLSearchParams({ client_id: 'client' }) })); }, 503, 'temporarily_unavailable'],
])('reports a failed database during %s as a server failure', async (_, call, status, error) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const response = await call();
  expect(response.status).toBe(status);
  const answer = await response.text();
  expect(JSON.parse(answer)).toMatchObject({ error });
  expect(answer).not.toContain('private database details');
  expect(log).toHaveBeenCalledOnce();
  log.mockRestore();
});

it.each([
  ['{', 'The request body must be JSON.'],
  [JSON.stringify({ client_name: 'Claude', redirect_uris: ['http://example.test/'] }), 'redirect_uri must use HTTPS or HTTP on a loopback host.'],
  [JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://example.test/', 'https://example.test'] }), 'redirect_uris must not contain duplicates.'],
])('explains invalid client metadata: %s', async (body, error_description) => {
  mocks.limit.mockResolvedValueOnce(true);
  const response = await registration(body);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'invalid_client_metadata', error_description });
});
