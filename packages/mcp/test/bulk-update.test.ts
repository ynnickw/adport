import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdportError, AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext, selectRuntimeCatalog, writeOutput, type AdportRuntime, type WriteOperation } from '@adport/core';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMcpServer } from '../src/index.js';
import { providerModules } from './provider-fixtures.js';
import { widget } from './widget-harness.js';
import { testClient } from './test-client.js';

const NAME = 'campaigns_bulk_update', ACCOUNT = '1234567890';
let data: string;
beforeEach(async () => { data = await mkdtemp(join(tmpdir(), 'adport-bulk-')); });
afterEach(async () => { vi.restoreAllMocks(); await rm(data, { recursive: true, force: true }); });

async function runtime(policy: Partial<typeof DEFAULT_POLICY> = {}) {
  return createContext({ providerModules: providerModules(), engine: new PolicyEngine({ ...DEFAULT_POLICY, ...policy }, new PendingStore(data), new AuditLog(data)) });
}
/** Stand-in for the platforms: report the current value and accept the change. */
function connect(context: AdportRuntime, provider: string, currency = 'EUR') {
  const adapter = context.ctx.providers.get(provider);
  vi.spyOn(adapter, 'listAccounts').mockResolvedValue([{ provider, id: ACCOUNT, name: 'Shop', currency }]);
  const read = vi.spyOn(adapter, 'previewWrite').mockImplementation(async (op: WriteOperation) => {
    const id = String(op.payload.ad_id ?? op.payload.ad_set_id ?? op.payload.campaign_id ?? op.payload.object_id);
    const micros = typeof op.payload.daily_budget_micros === 'number' ? op.payload.daily_budget_micros
      : typeof op.payload.daily_budget_cents === 'number' ? op.payload.daily_budget_cents * 10_000 : undefined;
    return { summary: `Change "Object ${id}"`, changes: micros ? [] : [`~ campaign ${id} status ENABLED → ${op.payload.status}`], coercions: [], serverValidated: true,
      budgetDeltas: micros ? [{ target: `"Object ${id}" daily budget`, fromMicros: 50_000_000, toMicros: micros }] : [] };
  });
  const apply = vi.spyOn(adapter, 'applyWrite').mockImplementation(async (op: WriteOperation) => ({ applied: true, resourceIds: [String(op.payload.campaign_id ?? op.payload.object_id ?? op.payload.ad_id)] }));
  return { read, apply };
}
const change = (value: Record<string, unknown>) => ({ provider: 'google', account_id: ACCOUNT, level: 'campaign', id: '1', ...value });
type Result = { pending_operation_id: string; preview: { summary: string; items: unknown[]; review: { fields: unknown[]; notices: string[] } }; result: { details: unknown; warnings?: string[] } };

it('changes campaigns, ad sets and ads on two platforms through the same native operations', async () => {
  const context = await runtime();
  const google = connect(context, 'google'), meta = connect(context, 'meta', 'USD');
  const changes = [
    change({ id: '1', status: 'paused' }), change({ id: '2', daily_budget: 60 }), change({ id: '9', level: 'ad', ad_group_id: '8', status: 'active' }),
    change({ provider: 'meta', id: '3', level: 'ad_group', daily_budget: 55 }), change({ provider: 'meta', id: '4', level: 'ad_group', status: 'paused' }),
  ];
  const preview = await context.registry.call(NAME, { changes }, context.ctx) as Result;
  expect(writeOutput.safeParse(preview).success).toBe(true);
  expect(preview.preview).toMatchObject({
    summary: 'Pause 1 campaign, pause 1 ad group, activate 1 ad, set 2 daily budgets in 2 accounts', serverValidated: true,
    items: [
      { provider: 'google', accountId: ACCOUNT, subject: 'Object 1', fields: [{ label: 'Status', before: 'ENABLED', after: 'PAUSED' }] },
      { subject: 'Object 2', fields: [{ label: 'Daily budget', format: 'money', currency: 'EUR', before: 50_000_000, after: 60_000_000 }] },
      { subject: 'Object 9' }, { provider: 'meta', subject: 'Object 3', fields: [{ label: 'Daily budget', currency: 'USD', after: 55_000_000 }] }, { subject: 'Object 4' },
    ],
    review: { provider: 'multiple', accountId: ACCOUNT, title: 'Apply 5 changes', notices: ['1 item will be able to spend after this is applied.'], fields: [
      { label: 'Changes', after: 5 }, { label: 'Daily budgets in total', currency: 'EUR', before: 50_000_000, after: 60_000_000 }, { currency: 'USD', before: 50_000_000, after: 55_000_000 },
    ] },
  });
  expect(google.read.mock.calls.map(([op]) => op.tool).sort()).toEqual(['google_set_ad_status', 'google_set_budget', 'google_set_campaign_status']);
  expect(meta.read.mock.calls.map(([op]) => [op.tool, op.payload])).toEqual(expect.arrayContaining([
    ['meta_set_budget', { object_id: '3', daily_budget_cents: 5500 }], ['meta_set_ad_set_status', { ad_set_id: '4', status: 'PAUSED' }],
  ]));
  expect(google.apply).not.toHaveBeenCalled();

  await expect(context.registry.call(NAME, { changes: changes.slice(1), pending_operation_id: preview.pending_operation_id }, context.ctx)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  const applied = await context.registry.call(NAME, { changes, pending_operation_id: preview.pending_operation_id }, context.ctx) as Result;
  expect(applied).toMatchObject({ applied: true, result: { details: { counts: { applied: 5, failed: 0, not_attempted: 0 } } } });
  expect(google.apply).toHaveBeenCalledTimes(3); expect(meta.apply).toHaveBeenCalledTimes(2);
});

it('handles 100 changes and reads each account list once', async () => {
  const context = await runtime(), meta = connect(context, 'meta');
  const changes = Array.from({ length: 100 }, (_, i) => change({ provider: 'meta', id: String(i + 1), daily_budget: 55 }));
  const preview = await context.registry.call(NAME, { changes }, context.ctx) as Result;
  expect(preview.preview.items).toHaveLength(100);
  expect(preview.preview.review.fields[1]).toMatchObject({ before: 5_000_000_000, after: 5_500_000_000 });
  expect(context.ctx.providers.get('meta').listAccounts).toHaveBeenCalledTimes(1);
  await context.registry.call(NAME, { changes, pending_operation_id: preview.pending_operation_id }, context.ctx);
  expect(meta.apply).toHaveBeenCalledTimes(100);
  await expect(context.registry.call(NAME, { changes: [...changes, change({ id: '101', status: 'paused' })] }, context.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
});

it('lists every correction at once and previews nothing', async () => {
  const context = await runtime(), google = connect(context, 'google');
  const error = await context.registry.call(NAME, { changes: [
    change({ id: '1', status: 'paused' }), change({ id: '1', status: 'active' }), change({ id: '2' }), change({ id: '3', status: 'paused', daily_budget: 5 }),
    change({ id: '4', level: 'ad', status: 'paused' }), change({ provider: 'linkedin', id: '5', status: 'active' }), change({ provider: 'microsoft', id: '6', level: 'ad_group', daily_budget: 5 }),
    change({ account_id: '123-456-7890', id: '1', status: 'paused' }), change({ provider: 'microsoft', id: '7', level: 'ad', status: 'paused' }),
  ] }, context.ctx).catch(value => value) as AdportError;
  expect(error.code).toBe('INVALID_INPUT');
  expect((error.details as { problems: Array<{ change: number; reason: string }> }).problems.map(({ change, reason }) => [change, reason])).toEqual([
    [2, 'Repeats change 1.'], [3, expect.stringContaining('exactly one')], [4, expect.stringContaining('exactly one')], [5, expect.stringContaining('ad_group_id')],
    [6, expect.stringContaining('advertiser consent')], [7, expect.stringContaining('ad groups on microsoft')], [8, 'Repeats change 1.'], [9, expect.stringContaining('campaign_id')],
  ]);
  expect(google.read).not.toHaveBeenCalled();
});

it('sets ad group budgets on every platform that has them and never swaps daily and lifetime amounts', async () => {
  const context = await runtime(), schedule: Record<string, string> = { tiktok: 'daily', reddit: 'lifetime', snapchat: 'daily' };
  const calls = Object.keys(schedule).map(provider => {
    const { read } = connect(context, provider);
    return read.mockImplementation(async (op: WriteOperation) => ({ summary: 'Change budget', changes: [], coercions: [], serverValidated: false,
      budgetDeltas: [{ target: `ad group 1 ${schedule[provider]} budget`, fromMicros: 50_000_000, toMicros: Number(op.payload.budget_micros ?? Number(op.payload.budget) * 1e6) }] }));
  });
  const group = (provider: string, value: Record<string, unknown>) => change({ provider, level: 'ad_group', ...value });
  // A platform that keeps one amount per campaign accepts the schedule the campaign has.
  const lifetime = await context.registry.call(NAME, { changes: [change({ provider: 'reddit', total_budget: 60 })] }, context.ctx) as Result;
  expect(lifetime.preview.items).toMatchObject([{ fields: [{ label: 'Total budget', after: 60_000_000 }] }]);
  schedule.tiktok = 'lifetime';
  await expect(context.registry.call(NAME, { changes: [change({ provider: 'tiktok', total_budget: 60 })] }, context.ctx)).resolves.toMatchObject({ status: 'pending_validation' });
  schedule.tiktok = 'daily'; for (const call of calls) call.mockClear();
  const right = [group('tiktok', { daily_budget: 55 }), group('reddit', { total_budget: 60 }), group('snapchat', { daily_budget: 52.5 })];
  const preview = await context.registry.call(NAME, { changes: right }, context.ctx) as Result;
  expect(calls.map(call => [call.mock.calls[0]![0].tool, call.mock.calls[0]![0].payload])).toEqual([
    ['tiktok_set_ad_group_budget', { ad_group_id: '1', budget: 55 }], ['reddit_set_ad_group_budget', { ad_group_id: '1', budget_micros: 60_000_000 }],
    ['snapchat_set_adsquad_budget', { ad_squad_id: '1', budget_micros: 52_500_000 }],
  ]);
  expect(preview.preview.items).toMatchObject([{ fields: [{ label: 'Daily budget' }] }, { fields: [{ label: 'Total budget' }] }, { fields: [{ label: 'Daily budget' }] }]);
  // The lifetime budget stays out of the daily total.
  expect(preview.preview.review.fields[1]).toMatchObject({ label: 'Daily budgets in total', before: 100_000_000, after: 107_500_000 });

  const error = await context.registry.call(NAME, { changes: [group('tiktok', { total_budget: 55 }), group('reddit', { daily_budget: 60 })] }, context.ctx).catch(value => value) as AdportError;
  expect((error.details as { problems: Array<{ reason: string }> }).problems.map(item => item.reason)).toEqual([
    'This is a daily budget. Set daily_budget instead of total_budget.', 'This is a lifetime budget. Set total_budget instead of daily_budget.',
  ]);
});

it('checks account access for every change and hides platforms outside the connection', async () => {
  const context = await runtime(); connect(context, 'google');
  const allowed = { ...context.ctx, authorizeToolCall: vi.fn((_tool: unknown, input: Record<string, unknown>) => { if (input.account_id === '999') throw new AdportError('POLICY_VIOLATION', 'Account 999 is not active.'); }) };
  await expect(context.registry.call(NAME, { changes: [change({ status: 'paused' }), change({ account_id: '999', id: '2', status: 'paused' })] }, allowed as never))
    .rejects.toMatchObject({ code: 'POLICY_VIOLATION', message: expect.stringContaining('Change 2 (campaign 2): Account 999 is not active.') });
  const selected = selectRuntimeCatalog(context, { profile: 'standard', providers: ['google'] });
  const schema = selected.registry.get(NAME).input;
  expect(schema.safeParse({ changes: [change({ status: 'paused' })] }).success).toBe(true);
  expect(schema.safeParse({ changes: [change({ provider: 'meta', status: 'paused' })] }).success).toBe(false);
  await expect(selected.registry.call(NAME, { changes: [change({ provider: 'meta', status: 'paused' })] }, selected.ctx)).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  expect(selectRuntimeCatalog(context, { profile: 'reporting', providers: null }).registry.list().map(tool => tool.name)).not.toContain(NAME);
});

it('shows every change in the approval card and the outcome of each one afterwards', async () => {
  const context = await runtime(), google = connect(context, 'google'); connect(context, 'meta', 'USD');
  const server = createMcpServer({ runtime: context, productionOnly: true }), client = testClient('bulk');
  const [ct, st] = InMemoryTransport.createLinkedPair(); await server.connect(st);
  try {
    await client.connect(ct); await client.listTools();
    const changes = [...Array.from({ length: 11 }, (_, i) => change({ id: String(i + 1), status: 'paused' })), change({ provider: 'meta', id: '20', daily_budget: 60 })];
    const preview = await client.callTool({ name: NAME, arguments: { changes } });
    expect(preview.isError).toBeFalsy();
    const ui = widget();
    ui.message({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: preview.structuredContent } });
    const card = ui.app.innerHTML;
    expect(card).toContain('Apply 12 changes');
    for (let i = 1; i <= 11; i++) expect(card).toContain(`<b>Object ${i}</b>`);
    expect(card).toContain('<small>Account 1234567890</small>');
    expect(card).toMatch(/Object 20.*\$50\.00.*\$60\.00/s);
    expect(card).toContain('Every platform validated the request');
    expect(card).toContain('Hold to apply');
    expect(card).not.toContain('Account multiple');

    google.apply.mockRejectedValueOnce(new AdportError('PROVIDER_ERROR', 'Campaign <locked>'));
    ui.approvals[0]!.click();
    const call = ui.sent.find(value => (value as { method?: string }).method === 'tools/call') as { id: number; params: { name: string; arguments: Record<string, unknown> } };
    const applied = await client.callTool({ name: call.params.name, arguments: call.params.arguments });
    ui.message({ jsonrpc: '2.0', id: call.id, result: applied });
    await new Promise(resolve => setTimeout(resolve));
    expect(ui.app.innerHTML).toContain('Applied with warnings');
    expect(ui.app.innerHTML.match(/data-outcome="applied"/g)).toHaveLength(11);
    expect(ui.app.innerHTML).toMatch(/data-outcome="failed">Not confirmed.*Campaign &lt;locked&gt;/s);
    const facts = ui.sent.find(value => (value as { method?: string }).method === 'ui/update-model-context') as { params: { structuredContent: { adport_operation: unknown } } };
    expect(facts.params.structuredContent.adport_operation).toMatchObject({ tool: NAME, counts: { applied: 11, failed: 1, not_attempted: 0 }, unfinished_changes: [{ status: 'failed' }] });
  } finally { await client.close(); await server.close(); }
});
