import { expect, it, vi } from 'vitest';
import { briefTools, createToolRegistry, PolicyEngine, policySchema, requiresDashboardApproval, toolInSelection, type AuditEntryStore, type BriefService, type PendingOperationStore, type ToolContext } from '../src/index.js';

function setup(providers: string[] | null = null) {
  const entries = new Map<string, Parameters<PendingOperationStore['put']>[0]>();
  const pending = { put: async operation => { entries.set(operation.id, operation); }, get: async id => entries.get(id), delete: async id => { entries.delete(id); },
    sweep: async () => {}, consume: async id => entries.delete(id) } as PendingOperationStore;
  const audit = { append: async () => {} } as unknown as AuditEntryStore, policy = policySchema.parse({});
  const service = {
    scopeId: 'project', get: vi.fn(),
    previewWrite: vi.fn(async () => ({ summary: 'Save brief', changes: [], coercions: [], budgetDeltas: [], serverValidated: true })),
    applyWrite: vi.fn(async () => ({ applied: true as const, resourceIds: ['project'] })),
  } satisfies BriefService;
  const adPlatform = vi.fn(() => { throw new Error('The brief must not reach an ad platform.'); });
  const context = (dashboardOperationId?: string) => ({ brief: service, providers: { get: adPlatform, list: adPlatform },
    engine: new PolicyEngine(policy, pending, audit, { dashboardUrl: id => `https://app.test/approvals/${id}`, ...(dashboardOperationId ? { dashboardOperationId } : {}) }),
    ...(providers ? { catalog: { selection: { profile: 'standard', providers } } } : {}) }) as unknown as ToolContext;
  return { service, context, registry: createToolRegistry({ briefTools: true }) };
}
type Preview = { pending_operation_id: string; dashboard_approval_url?: string };

it('exists only where projects are stored and stays available in every tool selection', () => {
  expect(createToolRegistry({}).list().map(tool => tool.name)).not.toContain('brief_get');
  const read = briefTools().find(tool => tool.name === 'brief_get')!;
  expect(toolInSelection(read, { profile: 'reporting', providers: ['meta'] })).toBe(true);
  for (const tool of briefTools()) expect(toolInSelection(tool, { profile: 'full', providers: [], categories: ['experiments'] })).toBe(true);
});

it('saves background, goals and notes after an ordinary confirmation', async () => {
  const { service, context, registry } = setup(['meta']), ctx = context();
  for (const [tool, input] of [['brief_save', { revision: 0, about: 'Shoes' }], ['brief_note_add', { text: 'Paused brand test' }]] as const) {
    const preview = await registry.call(tool, input, ctx) as Preview;
    expect(preview.dashboard_approval_url).toBeUndefined();
    await registry.call(tool, { ...input, pending_operation_id: preview.pending_operation_id }, ctx);
    expect(service.applyWrite).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'brief', accountId: 'project', tool }), ['meta']);
  }
  expect(requiresDashboardApproval(policySchema.parse({ require_dashboard_approval: true }), { provider: 'brief', tool: 'brief_save' })).toBe(false);
});

it('always sends rule changes to the dashboard, even when the project does not ask for that', async () => {
  const { service, context, registry } = setup(), input = { revision: 0, blocked_words: [] };
  const preview = await registry.call('brief_rules_save', input, context()) as Preview, id = preview.pending_operation_id;
  expect(preview.dashboard_approval_url).toBe(`https://app.test/approvals/${id}`);
  await expect(registry.call('brief_rules_save', { ...input, pending_operation_id: id }, context())).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
  expect(service.applyWrite).not.toHaveBeenCalled();
  await registry.call('brief_rules_save', { ...input, pending_operation_id: id }, context(id));
  expect(service.applyWrite).toHaveBeenCalledOnce();
});

it('explains that it needs a hosted project', async () => {
  const { context, registry } = setup();
  await expect(registry.call('brief_get', {}, { ...context(), brief: undefined })).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
});

it.each(['paying_customers', 'qualified_leads', 'profitable_revenue', 'market_validation', 'acquisition_payback'])(
  'reviews %s without inferring goals or authority', async outcome => {
    const { service, context, registry } = setup(), ctx = context();
    const payload = { revision: 3, objective: { outcome, source: 'CRM' }, priorities: ['Validate conversion tracking'] };
    const preview = await registry.call('brief_save', payload, ctx) as Preview;
    expect(service.applyWrite).not.toHaveBeenCalled();
    await registry.call('brief_save', { ...payload, pending_operation_id: preview.pending_operation_id }, ctx);
    expect(service.applyWrite).toHaveBeenCalledWith(expect.objectContaining({ payload }), null);
  },
);

it('guards versioned note reviews at the project and provider boundary', async () => {
  const { service, context, registry } = setup(['meta']), ctx = context();
  const payload = { note_id: '6d2c3ed3-2433-4012-b85e-d235bba42de8', version: 1, state: 'resolved', review_on: null };
  await expect(registry.call('brief_note_update', { ...payload, version: undefined }, ctx)).rejects.toThrow();
  const preview = await registry.call('brief_note_update', payload, ctx) as Preview;
  expect(service.applyWrite).not.toHaveBeenCalled();
  const apply = { ...payload, pending_operation_id: preview.pending_operation_id };
  await expect(registry.call('brief_note_update', { ...apply, state: 'active' }, ctx)).rejects.toThrow();
  await registry.call('brief_note_update', apply, ctx);
  await expect(registry.call('brief_note_update', apply, ctx)).rejects.toThrow();
  expect(service.applyWrite).toHaveBeenCalledOnce();
  expect(service.applyWrite).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'project', payload }), ['meta']);
});
