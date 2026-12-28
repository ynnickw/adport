import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createToolRegistry, toolInSelection, type AdProvider, type ToolSelection } from '@adport/core';
import { googleTools, type GoogleAdsProvider } from '@adport/provider-google';
import { toolSelectionFromForm } from '@/lib/mcp/tool-selection';
import { narrowToolSelectionFromUrl } from '@/lib/mcp/tool-url-filter';
const mocks = vi.hoisted(() => ({ session: vi.fn(), grants: vi.fn(), save: vi.fn(), sql: vi.fn() }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/mcp/oauth-repository', () => ({ listMcpOAuthGrants: mocks.grants }));
vi.mock('@/lib/assistants/tool-catalog', () => ({ saveToolSelection: mocks.save }));
vi.mock('@/lib/db', () => ({ db: () => mocks.sql }));
import { PATCH } from '@/app/api/assistant-connections/catalog/route';

const project = '11111111-1111-4111-8111-111111111111';
const user = '22222222-2222-4222-8222-222222222222';
const grant = { userId: user, clientId: 'client', resource: 'https://app.adport.test/mcp', organizationGroupId: null, status: 'active' };
const connection = { type: 'oauth', client_id: grant.clientId, user_id: user, resource: grant.resource, organization_group_id: null };
const selection = { profile: 'standard', providers: ['meta'] };
const patch = (body: unknown) => PATCH(new Request('https://app.adport.test/api/assistant-connections/catalog', {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}));
beforeEach(() => {
  vi.clearAllMocks(); mocks.session.mockResolvedValue({ organizationId: project, userId: user, role: 'owner' });
  mocks.grants.mockResolvedValue([grant]); mocks.save.mockResolvedValue(undefined); mocks.sql.mockResolvedValue([]);
});
describe('assistant catalog settings authorization', () => {
  it('persists an explicit selection for the current user’s active connection', async () => {
    expect((await patch({ organization_id: project, connection, selection })).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ organizationId: project, userId: user, clientId: 'client', resource: grant.resource }), selection);
  });
  it('preserves an intentionally empty platform selection', async () => {
    expect((await patch({ organization_id: project, connection, selection: { ...selection, providers: [] } })).status).toBe(200);
    expect(mocks.save.mock.calls[0]![1].providers).toEqual([]);
  });
  it('rejects another user even when the project administrator can see their grant', async () => {
    expect((await patch({ organization_id: project, connection: { ...connection, user_id: '33333333-3333-4333-8333-333333333333' }, selection })).status).toBe(403);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it.each(['member', 'viewer'])('lets a %s change only their own assistant', async role => {
    mocks.session.mockResolvedValue({ organizationId: project, userId: user, role });
    expect((await patch({ organization_id: project, connection, selection })).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledOnce();
    expect((await patch({ organization_id: project, connection: { ...connection, user_id: '33333333-3333-4333-8333-333333333333' }, selection })).status).toBe(403);
    expect((await patch({ organization_id: project, connection: { type: 'key', id: user }, selection })).status).toBe(403);
    expect(mocks.sql).not.toHaveBeenCalled();
    expect(mocks.save).toHaveBeenCalledOnce();
  });
  it('rejects inactive grants and forged organization scopes', async () => {
    mocks.grants.mockResolvedValue([{ ...grant, status: 'revoked' }]);
    expect((await patch({ organization_id: project, connection, selection })).status).toBe(404);
    mocks.grants.mockResolvedValue([grant]);
    expect((await patch({ organization_id: project, connection: { ...connection, organization_group_id: project }, selection })).status).toBe(404);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('rejects unknown platforms and API keys from another project', async () => {
    expect((await patch({ organization_id: project, connection, selection: { ...selection, providers: ['unknown'] } })).status).toBe(400);
    expect((await patch({ organization_id: project, connection: { type: 'key', id: user }, selection })).status).toBe(404);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('persists specialist category toolsets and parses them from consent forms', async () => {
    const withCats = { ...selection, categories: ['audiences', 'measurement'] };
    expect((await patch({ organization_id: project, connection, selection: withCats })).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(expect.anything(), withCats);
    const form = new FormData();
    form.set('tool_profile', 'standard');
    form.set('tool_platform_mode', 'selected');
    form.append('tool_providers', 'meta');
    form.append('tool_categories', 'audiences');
    form.append('tool_categories', 'audiences');
    expect(toolSelectionFromForm(form)).toEqual({ profile: 'standard', providers: ['meta'], categories: ['audiences'] });
  });
});

describe('narrowToolSelectionFromUrl', () => {
  it('narrows full grants by profile, providers, and categories', () => {
    const base = { profile: 'full' as const, providers: null };
    expect(narrowToolSelectionFromUrl(base, new URL('https://app.adport.test/mcp?profile=standard&providers=google,meta&categories=audiences')))
      .toEqual({ profile: 'standard', providers: ['google', 'meta'], categories: ['audiences'] });
    expect(narrowToolSelectionFromUrl(base, new URL('https://app.adport.test/mcp?categories=reporting,campaigns')))
      .toEqual({ profile: 'full', providers: null, categories: ['reporting', 'campaigns'] });
  });

  it('never escalates profile, providers, or categories beyond the stored grant', () => {
    expect(narrowToolSelectionFromUrl(
      { profile: 'reporting', providers: ['meta'] },
      new URL('https://app.adport.test/mcp?profile=full&providers=google,meta&categories=audiences'),
    )).toEqual({ profile: 'reporting', providers: ['meta'] });

    expect(narrowToolSelectionFromUrl(
      { profile: 'standard', providers: ['google', 'meta'], categories: ['audiences'] },
      new URL('https://app.adport.test/mcp?categories=audiences,experiments'),
    )).toEqual({ profile: 'standard', providers: ['google', 'meta'], categories: ['audiences'] });
  });

  it.each([
    [{ profile: 'full', providers: ['google'], categories: ['audiences'] }],
    [{ profile: 'standard', providers: ['google'] }],
    [{ profile: 'standard', providers: ['google'], categories: ['audiences'] }],
  ] satisfies Array<[ToolSelection]>)('keeps every filtered catalog inside the granted one: %j', granted => {
    const names = (selection: ToolSelection) => createToolRegistry({ providerModules: [{ provider: {} as AdProvider, tools: googleTools({} as GoogleAdsProvider) }] })
      .list().filter(tool => toolInSelection(tool, selection)).map(tool => tool.name);
    const allowed = names(granted);
    for (const path of ['/mcp?profile=standard', '/mcp?profile=reporting', '/mcp/claude', '/mcp/claude?profile=reporting']) {
      const filtered = names(narrowToolSelectionFromUrl(granted, new URL(path, 'https://app.adport.test')));
      expect(filtered.length).toBeGreaterThan(0);
      expect(filtered.filter(name => !allowed.includes(name)), path).toEqual([]);
    }
  });

  it('rejects unknown profile, provider, or category filters with HTTP 400', () => {
    const base = { profile: 'full' as const, providers: null };
    for (const query of ['?profile=admin', '?providers=unknown', '?categories=bogus', '?categories=']) {
      expect(() => narrowToolSelectionFromUrl(base, new URL(`https://app.adport.test/mcp${query}`))).toThrow();
    }
  });
});
