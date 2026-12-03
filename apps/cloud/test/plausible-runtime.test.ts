import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '@adport/core';
import { createTenantRuntime } from '@/lib/cloud/runtime';

const mocks = vi.hoisted(() => ({ credentials: vi.fn(), request: vi.fn() }));
vi.mock('undici', async importOriginal => ({ ...await importOriginal<typeof import('undici')>(), fetch: mocks.request }));
vi.mock('@/lib/cloud/repository', () => {
  const repository = {
    getOrganizationPolicy: async () => DEFAULT_POLICY,
    loadProviderCredentials: mocks.credentials,
    listOrganizationAdAccounts: async () => [{ provider: 'plausible', accountId: 'example.com', name: 'example.com', enabled: true }],
    loadEnabledAccountIds: async () => ({ plausible: new Set(['example.com']) }),
    PostgresAuditStore: class {}, PostgresPendingStore: class {}, PostgresFindingsStore: class {},
  };
  return { ...repository, loadProviderRuntimeState: async () => ({
    credentials: await repository.loadProviderCredentials(),
    enabledAccountIds: await repository.loadEnabledAccountIds(),
    inventory: await repository.listOrganizationAdAccounts(),
  }) };
});
const principal = { organizationId: 'project', scopes: ['tools:read'] };
afterEach(() => vi.clearAllMocks());

it('discovers unavailable Plausible reads and points owners to Analytics & tracking', async () => {
  mocks.credentials.mockResolvedValue({});
  const runtime = await createTenantRuntime(principal, { surface: 'mcp', catalog: { profile: 'reporting', providers: ['plausible'] } });
  const result = await runtime.registry.call('capabilities_list', { provider: 'plausible' }, runtime.ctx);
  expect(result).toMatchObject({ total_matches: 2, tools: expect.arrayContaining([expect.objectContaining({
    read_only: true, enabled: false, blockers: ['not_connected'], next_steps: [expect.stringContaining('Analytics & tracking')],
  })]) });
  expect(mocks.request).not.toHaveBeenCalled();
});

it('reads only enabled sites through the shared tools', async () => {
  mocks.credentials.mockResolvedValue({ plausible: { url: 'https://plausible.io', apiKey: 'local-test' } });
  const runtime = await createTenantRuntime(principal, { surface: 'api', catalog: { profile: 'reporting', providers: ['plausible'] } });
  expect(await runtime.ctx.providers.get('plausible').listAccounts()).toMatchObject([{ id: 'example.com' }]);
  const tools = runtime.registry.list().filter(tool => tool.namespace === 'analytics');
  expect(tools).toHaveLength(2);
  for (const tool of tools) expect(() => runtime.ctx.authorizeToolCall!(tool, { provider: 'plausible', account_id: 'other.example' })).toThrow(/not active/);
  await expect(runtime.registry.call('analytics_goals', { provider: 'matomo', account_id: 'example.com' }, runtime.ctx)).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  expect(mocks.request).not.toHaveBeenCalled();
  mocks.request.mockResolvedValueOnce(Response.json({ goals: [{ id: 4, goal_type: 'event', display_name: 'Purchase', event_name: 'Purchase', page_path: null, custom_props: {} }],
    meta: { after: null, before: null, limit: 100 } }));
  await expect(runtime.registry.call('analytics_goals', { provider: 'plausible', account_id: 'example.com' }, runtime.ctx))
    .resolves.toMatchObject({ provider: 'plausible', goals: [{ id: '4', name: 'Purchase' }] });
  expect(mocks.request.mock.calls[0]![0]).toBe('https://plausible.io/api/v1/sites/goals?site_id=example.com&limit=100');
});
