import { POST as revoke } from '@/app/oauth/revoke/route';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { POST } from '@/app/oauth/token/route';
import Authorize from '@/app/oauth/authorize/page';
import { OAuthGrantError, mcpResourceUrl } from '@/lib/mcp/oauth';

const mocks = vi.hoisted(() => ({ revoke: vi.fn(), exchange: vi.fn(), principal: vi.fn(), client: vi.fn() }));
vi.mock('@/lib/mcp/oauth-repository', () => ({ revokeMcpOAuthToken: mocks.revoke, getMcpOAuthClient: mocks.client, exchangeMcpRefreshToken: mocks.exchange }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.principal }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'fixture' } } }) } }) }));
vi.mock('@/lib/organizations/workspaces', () => ({ listProjectAccess: async () => [] }));
vi.mock('@/lib/assistants/tool-catalog', () => ({ connectedCatalogProviders: async () => ({}) }));
vi.mock('@/components/connections/logos', () => ({ BrandLockup: () => null }));
vi.mock('@/components/ui/ui', () => ({ AuthFrame: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/app/oauth/authorize/consent-view', () => ({ ConsentView: () => <div>Consent</div> }));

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
  mocks.principal.mockRejectedValueOnce(new Error('You do not have access to this organization.'));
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
