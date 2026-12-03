import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '@adport/core';
import { createTenantRuntime } from '@/lib/cloud/runtime';

const mocks = vi.hoisted(() => ({ credentials: vi.fn() }));
vi.mock('@/lib/cloud/repository', () => {
  const repository = {
    getOrganizationPolicy: async () => DEFAULT_POLICY,
    loadProviderCredentials: mocks.credentials,
    listOrganizationAdAccounts: async () => [{ provider: 'posthog', accountId: '2', name: 'Selected project', enabled: true }],
    loadEnabledAccountIds: async () => ({ posthog: new Set(['2']) }),
    PostgresAuditStore: class {}, PostgresPendingStore: class {}, PostgresFindingsStore: class {},
  };
  return { ...repository, loadProviderRuntimeState: async () => ({
    credentials: await repository.loadProviderCredentials(),
    enabledAccountIds: await repository.loadEnabledAccountIds(),
    inventory: await repository.listOrganizationAdAccounts(),
  }) };
});
const principal = { organizationId: 'project', scopes: ['tools:read'] };
const grant = { region: 'eu', projectIds: ['2', '3'], scopes: ['project:read'], grantId: 'g', accessToken: 'pha_access', refreshToken: 'phr_refresh',
  expiresAt: Math.floor(Date.now() / 1000) + 3600, connectionId: 'connection' };
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

it('discovers unavailable PostHog reads without contacting PostHog', async () => {
  mocks.credentials.mockResolvedValue({});
  const wire = vi.fn(); vi.stubGlobal('fetch', wire);
  const runtime = await createTenantRuntime(principal, { surface: 'mcp', catalog: { profile: 'reporting', providers: ['posthog'] } });
  expect(await runtime.registry.call('capabilities_list', { provider: 'posthog' }, runtime.ctx)).toMatchObject({ total_matches: 2,
    tools: expect.arrayContaining([expect.objectContaining({ read_only: true, enabled: false, blockers: ['not_connected'] })]) });
  expect(wire).not.toHaveBeenCalled();
});

it('reads only enabled projects in the grant’s region through the shared tools', async () => {
  mocks.credentials.mockResolvedValue({ posthog: grant });
  const wire = vi.fn(); vi.stubGlobal('fetch', wire);
  const runtime = await createTenantRuntime(principal, { surface: 'mcp', catalog: { profile: 'reporting', providers: ['posthog'] } });
  const tools = runtime.registry.list().filter(tool => tool.namespace === 'analytics');
  expect(tools.map(tool => tool.name).sort()).toEqual(['analytics_acquisition_report', 'analytics_goals']);
  expect(runtime.registry.list().some(tool => tool.name.startsWith('posthog_'))).toBe(false);
  // Project 3 is granted by PostHog but not enabled in Adport; project 4 was never granted.
  for (const tool of tools) for (const id of ['3', '4']) expect(() => runtime.ctx.authorizeToolCall!(tool, { provider: 'posthog', account_id: id })).toThrow(/not active/);
  wire.mockResolvedValueOnce(Response.json({ id: 2, project_id: 2, name: 'Selected project', timezone: 'UTC', marketing_analytics_config: { conversion_goals: [] } }))
    .mockResolvedValueOnce(Response.json({ count: 1, results: [{ id: 11, name: 'Purchase', deleted: false }] }))
    .mockResolvedValueOnce(Response.json({ count: 0, next: null, previous: null, results: [] }));
  await expect(runtime.registry.call('analytics_goals', { provider: 'posthog', account_id: '2' }, runtime.ctx))
    .resolves.toMatchObject({ provider: 'posthog', goals: [{ id: 'action:11', name: 'Purchase', counting_method: 'per_event' }] });
  expect(wire.mock.calls.map(([url]) => new URL(url).origin)).toEqual(['https://eu.posthog.com', 'https://eu.posthog.com', 'https://eu.posthog.com']);
  expect(wire.mock.calls.every(([, init]) => init.headers.authorization === 'Bearer pha_access')).toBe(true);
});
