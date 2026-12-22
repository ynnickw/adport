import { describe, expect, it, vi } from 'vitest';
import { alertSaveSchema, createToolRegistry, hashOperation, monitoringTools, PolicyEngine, policySchema, requiresDashboardApproval, scheduledReportSaveSchema, type AuditEntryStore, type MonitoringService, type PendingOperationStore, type ToolContext } from '../src/index.js';

function memoryEngine(policy = policySchema.parse({ require_dashboard_approval: true })) {
  const entries = new Map<string, Parameters<PendingOperationStore['put']>[0]>();
  const pending: PendingOperationStore = {
    put: async operation => { entries.set(operation.id, operation); }, get: async id => entries.get(id), delete: async id => { entries.delete(id); },
    sweep: async () => {}, consume: async id => entries.delete(id),
  } as PendingOperationStore;
  return new PolicyEngine(policy, pending, { append: async () => {} } as unknown as AuditEntryStore);
}

function setup(providers: string[] | null = null) {
  const preview = { summary: 'Create alert', changes: [], coercions: [], budgetDeltas: [], serverValidated: true };
  const service = {
    scopeId: 'project', listAlerts: vi.fn(async () => ({ alerts: [], limit: { used: 0, max: 1, check_every_hours: 24 }, email_ready: true })), listSchedules: vi.fn(),
    previewWrite: vi.fn(async () => preview), applyWrite: vi.fn(async () => ({ applied: true as const, resourceIds: ['alert'] })),
  } satisfies MonitoringService;
  const providerAccess = vi.fn(() => { throw new Error('Monitoring must not reach an ad platform.'); });
  const ctx = { monitoring: service, engine: memoryEngine(), providers: { get: providerAccess, list: providerAccess },
    ...(providers ? { catalog: { selection: { profile: 'full', providers } } } : {}) } as unknown as ToolContext;
  const registry = createToolRegistry({ monitoringTools: true });
  return { service, ctx, registry, providerAccess };
}
const input = { provider: 'google', ad_account_id: '1', metric: 'spend', condition: 'above', threshold: 100, time_zone: 'UTC' };

describe('monitoring tools', () => {
  it('exist only where a scheduler runs', () => {
    const names = (options: Parameters<typeof createToolRegistry>[0]) => createToolRegistry(options).list().map(tool => tool.name);
    expect(names({})).not.toContain('alerts_list');
    const reg = createToolRegistry({ monitoringTools: true });
    expect(reg.list().map(tool => tool.name)).toEqual(expect.arrayContaining(monitoringTools().map(tool => tool.name)));
    expect(reg.get('alert_save').annotations.destructive).toBe(true);
    expect(reg.get('scheduled_report_save').annotations.destructive).toBe(true);
  });

  it('previews before saving and never touches an ad platform', async () => {
    const { service, ctx, registry, providerAccess } = setup();
    const preview = await registry.call('alert_save', input, ctx) as { status: string; pending_operation_id: string; dashboard_approval_url?: string };
    expect(preview).toMatchObject({ status: 'pending_validation', applied: false });
    expect(service.applyWrite).not.toHaveBeenCalled();
    await expect(registry.call('alert_save', { ...input, threshold: 1, pending_operation_id: preview.pending_operation_id }, ctx)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
    expect(await registry.call('alert_save', { ...input, pending_operation_id: preview.pending_operation_id }, ctx)).toMatchObject({ applied: true, result: { resourceIds: ['alert'] } });
    expect(service.applyWrite).toHaveBeenCalledOnce();
    expect(service.applyWrite).toHaveBeenCalledWith(expect.objectContaining({ provider: 'monitoring', accountId: 'project', payload: input }), null);
    expect(providerAccess).not.toHaveBeenCalled();
  });

  it('passes the platform limits of a connection to the project service', async () => {
    const { service, ctx, registry } = setup(['meta']);
    await registry.call('alerts_list', {}, ctx);
    expect(service.listAlerts).toHaveBeenCalledWith(['meta']);
  });

  it('is unavailable without a hosted project', async () => {
    const { ctx, registry } = setup();
    await expect(registry.call('alerts_list', {}, { ...ctx, monitoring: undefined })).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('keeps ad changes behind dashboard approval while alerts are not ad changes', () => {
    const policy = policySchema.parse({ require_dashboard_approval: true });
    expect(requiresDashboardApproval(policy, { provider: 'monitoring', tool: 'alert_save' })).toBe(false);
    expect(requiresDashboardApproval(policy, { provider: 'google', tool: 'alert_save' })).toBe(true);
    const op = { tool: 'alert_save', provider: 'monitoring', accountId: 'project', kind: 'update' as const, payload: {} };
    expect(hashOperation(op, policy)).toBe(hashOperation(op, policySchema.parse({})));
  });

  it('rejects malformed rules and recipients', () => {
    for (const value of [{ threshold: -1 }, { threshold: Number.NaN }, { window: '90_days' }, { recipients: ['nobody'] }, { recipients: [] }, { conversion_delay_days: 15 }]) {
      expect(alertSaveSchema.safeParse(value).success).toBe(false);
    }
    for (const value of [{ frequency: 'hourly' }, { day_of_month: 31 }, { weekday: 0 }, { hour: 24 }]) expect(scheduledReportSaveSchema.safeParse(value).success).toBe(false);
  });
});
