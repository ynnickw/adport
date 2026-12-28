import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdportError, defineTool, ToolRegistry, type ToolContext } from '@adport/core';
import { z } from 'zod';
import type { TenantPrincipal } from '@/lib/types';
import { HttpError } from '@/lib/http';

const mocks = vi.hoisted(() => ({ principal: vi.fn(), call: vi.fn(), get: vi.fn() }));
vi.mock('@/lib/assistants/tool-catalog', () => ({ loadToolSelection: async () => ({ profile: 'full', providers: null }) }));
vi.mock('@/lib/auth/principal', () => ({
  apiPrincipal: mocks.principal,
  requireScope: (principal: TenantPrincipal, scope: string) => { if (!principal.scopes.includes(scope as never)) throw new HttpError('Missing required scope.', 403); },
}));
vi.mock('@/lib/runtime/runtime', () => ({ createTenantRuntime: async () => ({ registry: { get: mocks.get, call: mocks.call }, ctx: {} }) }));
import { POST } from '@/app/api/v1/tools/[tool]/route';

const principal: TenantPrincipal = { organizationId: 'project', userId: 'user', role: 'owner', scopes: ['tools:read'], grantedScopes: ['tools:read', 'tools:write'] };
const invoke = (body = '{}') => POST(new Request('https://app.adport.test/api/v1/tools/campaign_pause', { method: 'POST', body }), { params: Promise.resolve({ tool: 'campaign_pause' }) });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.principal.mockResolvedValue(principal);
  mocks.get.mockReturnValue({ annotations: { readOnly: false } });
  mocks.call.mockResolvedValue({ preview: true });
});

describe('REST tool scopes', () => {
  it('runs a Free editor’s authorized request through the tool registry', async () => {
    mocks.principal.mockResolvedValue({ ...principal, scopes: ['tools:read', 'tools:write'] });
    const response = await invoke();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ preview: true });
    expect(mocks.call).toHaveBeenCalledOnce();
  });
  it('keeps a viewer as a permission denial without an upsell', async () => {
    mocks.principal.mockResolvedValue({ ...principal, role: 'viewer' });
    const response = await invoke();
    expect(response.status).toBe(403);
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it('keeps reads available with the read scope', async () => {
    mocks.get.mockReturnValue({ annotations: { readOnly: true } });
    expect((await invoke()).status).toBe(200);
    expect(mocks.call).toHaveBeenCalledOnce();
  });
});

describe('REST tool failures', () => {
  it('says what happened to an approved change', async () => {
    mocks.principal.mockResolvedValue({ ...principal, scopes: ['tools:read', 'tools:write'] });
    const details = { approval_consumed: true, apply_state: 'APPLIED_AUDIT_UNCONFIRMED', resource_ids: ['7'] };
    mocks.call.mockRejectedValue(new AdportError('PROVIDER_ERROR', 'Do not repeat the write.', details));
    const response = await invoke();
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'Do not repeat the write.', code: 'PROVIDER_ERROR', details });
  });
  it('names the input field that is wrong', async () => {
    const registry = new ToolRegistry();
    registry.register(defineTool({ name: 'campaign_pause', namespace: 'google', description: 'Fixture', input: z.object({ campaign_id: z.string() }), annotations: { readOnly: true }, handler: async () => ({}) }));
    mocks.get.mockImplementation(name => registry.get(name));
    mocks.call.mockImplementation((name, input) => registry.call(name, input, {} as ToolContext));
    const response = await invoke();
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'Invalid input for campaign_pause', code: 'INVALID_INPUT', details: [{ path: ['campaign_id'] }] });
  });
  it.each(['', '{bad'])('asks for a JSON body: %j', async body => {
    mocks.get.mockReturnValue({ annotations: { readOnly: true } });
    const response = await invoke(body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Send a JSON object as the request body.' });
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it('hides the text of an unexpected failure', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.get.mockReturnValue({ annotations: { readOnly: true } });
    mocks.call.mockRejectedValue(new Error('connect postgres://user:secret@db'));
    const response = await invoke();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Internal server error.' });
    log.mockRestore();
  });
});
