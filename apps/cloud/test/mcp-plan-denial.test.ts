import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '@/lib/http';
import type { TenantPrincipal } from '@/lib/types';

const mocks = vi.hoisted(() => ({
  principal: vi.fn(),
  runtime: vi.fn(),
  server: vi.fn(),
  uiServer: vi.fn(),
  oauthClient: vi.fn(),
  membership: vi.fn(),
  capture: vi.fn(),
}));

vi.mock('@/lib/assistants/tool-catalog', () => ({ principalToolSelection: async () => ({ profile: 'full', providers: null }) }));
vi.mock('@/lib/db', () => ({ db: () => mocks.membership }));
vi.mock('@/lib/product-analytics/product-analytics', () => ({ captureProductEvent: mocks.capture }));
vi.mock('@/lib/auth/principal', () => ({ apiPrincipal: mocks.principal }));
vi.mock('@/lib/runtime/runtime', () => ({ createTenantRuntime: mocks.runtime }));
vi.mock('@/lib/mcp/projects', () => ({ routeMcpProjects: (runtime: unknown) => runtime }));
vi.mock('@/lib/mcp/oauth-repository', () => ({ getMcpOAuthClient: mocks.oauthClient }));
vi.mock('@adport/mcp', async importOriginal => ({ ...await importOriginal<typeof import('@adport/mcp')>(), createMcpServer: mocks.server, createMcpUiServer: mocks.uiServer }));
vi.mock('@/lib/mcp/http', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/mcp/http')>(), serveMcpHttp: async () => Response.json({ ok: true }) }));

import { POST } from '@/app/mcp/route';

const freePrincipal: TenantPrincipal = {
  organizationId: 'fictional-org',
  userId: 'fictional-user',
  oauthTokenId: 'fictional-token-id',
  clientId: 'fictional-client',
  role: 'owner',
  scopes: ['tools:read'],
  grantedScopes: ['tools:read', 'tools:write'],
  entitlement: { planId: 'reader', planName: 'Free', writeAccess: true },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.membership.mockResolvedValue([{ role: 'owner' }]);
  mocks.principal.mockResolvedValue(freePrincipal);
  mocks.runtime.mockResolvedValue({});
  mocks.oauthClient.mockResolvedValue(undefined);
  mocks.server.mockReturnValue({ connect: vi.fn().mockResolvedValue(undefined) });
  mocks.uiServer.mockReturnValue({ connect: vi.fn().mockResolvedValue(undefined) });
});

async function serverOptions(principal = freePrincipal) {
  mocks.principal.mockResolvedValue(principal);
  const response = await POST(new Request('https://app.adport.test/mcp', { method: 'POST' }));
  expect(response.status).toBe(200);
  return mocks.server.mock.calls[0]![0];
}

describe('hosted MCP entitlement explanation', () => {
  it.each(['resources/read', 'resources/list', 'resources/templates/list'])('authenticates %s while avoiding tenant/provider and billing runtime assembly', async method => {
    mocks.oauthClient.mockResolvedValue({ redirectUris: ['https://claude.ai/api/mcp/auth_callback'] });
    const response = await POST(new Request('https://app.adport.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { uri: 'ui://adport/insight-card-v3.html' } }) }));
    expect(response.status).toBe(200); expect(mocks.principal).toHaveBeenCalledOnce();
    expect(mocks.runtime).not.toHaveBeenCalled(); expect(mocks.server).not.toHaveBeenCalled(); expect(mocks.membership).not.toHaveBeenCalled();
    expect(mocks.uiServer).toHaveBeenCalledWith(expect.objectContaining({ name: 'adport-cloud', uiDomain: null, uiResourceDomains: expect.arrayContaining([new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin]) }));
  });

  it('does not let an unauthenticated UI resource request reach either server', async () => {
    mocks.principal.mockRejectedValueOnce(new HttpError('Unauthorized', 401));
    const response = await POST(new Request('https://app.adport.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'ui://adport/insight-card-v3.html' } }) }));
    expect(response.status).toBe(401); expect(response.headers.get('www-authenticate')).toContain('resource_metadata=');
    expect(mocks.runtime).not.toHaveBeenCalled(); expect(mocks.uiServer).not.toHaveBeenCalled(); expect(mocks.server).not.toHaveBeenCalled();
  });

  it('keeps forged resource headers on business calls in the normal scope and policy server', async () => {
    await POST(new Request('https://app.adport.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json', 'mcp-method': 'resources/read' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'some_write', arguments: {} } }) }));
    expect(mocks.runtime).toHaveBeenCalledOnce(); expect(mocks.uiServer).not.toHaveBeenCalled(); expect(mocks.server).toHaveBeenCalledWith(expect.objectContaining({ scopes: ['tools:read'] }));
  });

  it('selects Claude metadata without requiring an initialize request', async () => {
    mocks.oauthClient.mockResolvedValue({ redirectUris: ['https://claude.ai/api/mcp/auth_callback'] });
    const options = await serverOptions();
    expect(options.uiDomain).toBeNull();
    expect(mocks.oauthClient).toHaveBeenCalledWith('fictional-client');
    expect(options.scopes).toEqual(['tools:read']);
    expect(options.uiResourceDomains).toContain(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin);
    expect(options.uiConnectDomains).toEqual([new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin]);
  });

  it('preserves default metadata for other clients and skips lookup for API keys', async () => {
    expect((await serverOptions({ ...freePrincipal, oauthTokenId: undefined, apiKeyId: 'key' })).uiDomain).toBeUndefined();
    expect(mocks.oauthClient).not.toHaveBeenCalled();
  });
  it('directs missing-provider recovery to cloud account setup, not a local CLI command', async () => {
    const options = await serverOptions();
    expect(options.productionOnly).toBe(true);
    expect(options.notConnectedMessage).toContain('Connections in the Adport dashboard');
    expect(options.notConnectedMessage).toContain('Accounts to enable agent access');
    expect(options.notConnectedMessage).not.toMatch(/adport connect|--demo/);
  });

  it('allows a Free editor to use the granted write scope without an upgrade', async () => {
    const options = await serverOptions({ ...freePrincipal, scopes: ['tools:read', 'tools:write'] });
    expect(options.scopes).toContain('tools:write');
    expect(options.scopeDenials).toBeUndefined();
    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it('does not mislabel a missing OAuth write scope as a plan limit', async () => {
    const options = await serverOptions({ ...freePrincipal, grantedScopes: ['tools:read'] });
    expect(options.scopeDenials).toBeUndefined();
    expect(options.scopes).toEqual(['tools:read']);
  });

  it('does not offer plan-blocked tools to a viewer', async () => {
    expect((await serverOptions({ ...freePrincipal, role: 'viewer' })).scopeDenials).toBeUndefined();
  });

  it('preserves entitled write access', async () => {
    const options = await serverOptions({
      ...freePrincipal,
      scopes: ['tools:read', 'tools:write'],
      entitlement: { planId: 'premium', planName: 'Premium', writeAccess: true },
    });
    expect(options.scopeDenials).toBeUndefined();
    expect(options.scopes).toEqual(['tools:read', 'tools:write']);
  });

  it('does not invent a plan limit when entitlement information is absent', async () => {
    expect((await serverOptions({ ...freePrincipal, entitlement: undefined })).scopeDenials).toBeUndefined();
  });
});

it('does not prompt for reauthorization or disclose infrastructure failures', async () => {
  mocks.principal.mockRejectedValueOnce(Object.assign(new Error('private connection details'), { code: 'QUEUE_TIMEOUT' }));
  const response = await POST(new Request('https://app.adport.test/mcp', { method: 'POST' }));
  expect(response.status).toBe(503);
  expect(response.headers.has('www-authenticate')).toBe(false);
  expect(await response.text()).not.toContain('private connection details');
});
