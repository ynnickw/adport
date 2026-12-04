import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext, selectRuntimeCatalog, withProjectRouting, type AdProvider } from '@adport/core';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { providerModules } from './provider-fixtures.js';
import { createMcpServer } from '../src/index.js';

const preview = { summary: 'Campaign status', changes: [], coercions: [], budgetDeltas: [], serverValidated: false };
const campaignCases = [
  ['amazon', 'status', 'ENABLED', 'PAUSED'],
  ['apple', 'status', 'ENABLED', 'PAUSED'],
  ['ebay', 'status', 'active', 'paused'],
  ['google', 'status', 'ENABLED', 'PAUSED'],
  ['gravity', 'status', 'active', 'paused'],
  ['linkedin', 'status', null, 'PAUSED'],
  ['meta', 'status', 'ACTIVE', 'PAUSED'],
  ['microsoft', 'status', 'Active', 'Paused'],
  ['openai', 'status', 'active', 'paused'],
  ['pinterest', 'status', 'ACTIVE', 'PAUSED'],
  ['reddit', 'configured_status', 'ACTIVE', 'PAUSED'],
  ['snapchat', 'status', 'ACTIVE', 'PAUSED'],
  ['spotify', 'status', 'ACTIVE', 'PAUSED'],
  ['tiktok', 'operation_status', 'ENABLE', 'DISABLE'],
  ['unity', 'status', 'active', 'paused'],
  ['x', 'status', 'ACTIVE', 'PAUSED'],
] as const;
// Unity campaign IDs are 24-character hex strings.
const campaignIdFor = (provider: string, id: string) => provider === 'unity' ? '50ed569d57fe1f324a15fbf7' : id;

let data: string;
beforeEach(async () => { data = await mkdtemp(join(tmpdir(), 'adport-campaign-tool-')); });
afterEach(async () => { await rm(data, { recursive: true, force: true }); });

async function runtime(directory = data) {
  const engine = new PolicyEngine(DEFAULT_POLICY, new PendingStore(directory), new AuditLog(directory));
  return createContext({ providerModules: providerModules(), engine });
}

it.each(campaignCases)('translates shared campaign status into the real %s write schema before preview', async (provider, field, active, paused) => {
  const context = await runtime();
  const selected = selectRuntimeCatalog(context, { profile: 'standard', providers: [provider] });
  const adapter = context.ctx.providers.get(provider);
  const call = vi.spyOn(adapter, 'previewWrite').mockResolvedValue(preview);
  const apply = vi.spyOn(adapter, 'applyWrite');
  const id = provider === 'spotify' ? '11111111-1111-4111-8111-111111111111' : '1234567890';
  const args = { provider, account_id: id, campaign_id: campaignIdFor(provider, id) };
  await expect(selected.registry.call('campaign_set_status', { ...args, status: 'paused' }, selected.ctx)).resolves.toMatchObject({ status: 'pending_validation' });
  const identifiers = provider === 'tiktok' ? { campaign_ids: [id] } : { campaign_id: args.campaign_id };
  expect(call).toHaveBeenLastCalledWith(expect.objectContaining({ tool: provider + '_set_campaign_status', accountId: id, payload: { ...identifiers, [field]: paused } }), expect.any(Object));
  if (active) {
    await selected.registry.call('campaign_set_status', { ...args, status: 'active' }, selected.ctx);
    expect(call).toHaveBeenLastCalledWith(expect.objectContaining({ payload: { ...identifiers, [field]: active } }), expect.any(Object));
  } else {
    await expect(selected.registry.call('campaign_set_status', { ...args, status: 'active' }, selected.ctx)).rejects.toThrow(/advertiser consent/);
    expect(call).toHaveBeenCalledTimes(1);
  }
  expect(apply).not.toHaveBeenCalled();
});

it('binds approval to the shared operation, provider, account and exact status', async () => {
  const context = await runtime();
  const meta = context.ctx.providers.get('meta'), google = context.ctx.providers.get('google');
  vi.spyOn(meta, 'previewWrite').mockResolvedValue(preview);
  const apply = vi.spyOn(meta, 'applyWrite').mockResolvedValue({ applied: true, resourceIds: ['1234'] });
  const other = vi.spyOn(google, 'applyWrite');
  const args = { provider: 'meta', account_id: '1234567890', campaign_id: '1234', status: 'paused' };
  const result = await context.registry.call('campaign_set_status', args, context.ctx) as { pending_operation_id: string };
  const approved = { ...args, pending_operation_id: result.pending_operation_id };
  for (const change of [{ provider: 'google' }, { account_id: '1111111111' }, { campaign_id: '9999' }, { status: 'active' }]) {
    await expect(context.registry.call('campaign_set_status', { ...approved, ...change }, context.ctx)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  }
  await expect(context.registry.call('meta_set_campaign_status', {
    account_id: args.account_id, campaign_id: args.campaign_id, status: 'PAUSED', pending_operation_id: result.pending_operation_id,
  }, context.ctx)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  expect(apply).not.toHaveBeenCalled();
  expect(other).not.toHaveBeenCalled();
  await expect(context.registry.call('campaign_set_status', approved, context.ctx)).resolves.toMatchObject({ applied: true });
  await expect(context.registry.call('campaign_set_status', approved, context.ctx)).rejects.toMatchObject({ code: 'PENDING_NOT_FOUND' });
  expect(apply).toHaveBeenCalledTimes(1);
  expect(await new AuditLog(data).read()).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: 'validated', tool: 'campaign_set_status', provider: 'meta', accountId: args.account_id }),
    expect.objectContaining({ event: 'applied', tool: 'campaign_set_status', provider: 'meta', accountId: args.account_id }),
  ]));
});

it('keeps a hosted approval tied to its project and echoes the approval arguments in the MCP widget', async () => {
  const first = '11111111-1111-4111-8111-111111111111';
  const second = '22222222-2222-4222-8222-222222222222';
  const selection = { profile: 'standard', providers: ['meta'] } as const;
  const projects = new Map([
    [first, selectRuntimeCatalog(await runtime(join(data, 'first')), selection)],
    [second, selectRuntimeCatalog(await runtime(join(data, 'second')), selection)],
  ]);
  const target = projects.get(first)!;
  const meta = target.ctx.providers.get('meta');
  vi.spyOn(meta, 'previewWrite').mockResolvedValue(preview);
  const apply = vi.spyOn(meta, 'applyWrite').mockResolvedValue({ applied: true, resourceIds: ['1234'] });
  const other = vi.spyOn(projects.get(second)!.ctx.providers.get('meta'), 'applyWrite');
  const routed = withProjectRouting(target, {
    list: async () => [...projects.keys()].map(id => ({ id, name: id, organization_name: 'Workspace', role: 'owner', providers: ['meta'] })),
    resolve: async id => projects.get(id)!,
  });
  const server = createMcpServer({ runtime: routed, productionOnly: true });
  const client = new Client({ name: 'campaign-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    await client.listTools();
    const name = 'campaign_set_status';
    const args = { project_id: first, provider: 'meta', account_id: '1234567890', campaign_id: '1234', status: 'paused' };
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      applied: false,
      _adport: { provider: 'meta', accountId: args.account_id, approval: { arguments: args } },
    });
    const pending = (result.structuredContent as { pending_operation_id?: string } | undefined)?.pending_operation_id;
    expect(typeof pending).toBe('string');
    const rejected = await client.callTool({ name, arguments: { ...args, project_id: second, pending_operation_id: pending } });
    expect(rejected.isError).toBe(true);
    expect(other).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    const confirmed = await client.callTool({ name, arguments: { ...args, pending_operation_id: pending } });
    expect(confirmed.structuredContent).toMatchObject({ applied: true });
    expect(apply).toHaveBeenCalledTimes(1);
  } finally {
    await client.close();
    await server.close();
  }
});

it('normalizes campaign inventory through the scoped native reads, including GAQL and native IDs', async () => {
  const context = await runtime();
  const google = context.ctx.providers.get('google') as AdProvider & { gaqlSearch(): Promise<unknown> };
  const meta = context.ctx.providers.get('meta') as AdProvider & { listCampaigns(): Promise<unknown> };
  const googleRead = vi.spyOn(google, 'gaqlSearch').mockResolvedValue([
    { campaign: { id: '1', name: 'Search', status: 'ENABLED' } },
    { campaign: { id: '2', name: 'Brand', status: 'PAUSED' } },
  ]);
  const metaRead = vi.spyOn(meta, 'listCampaigns').mockResolvedValue({ campaigns: [{ id: '3', name: 'Meta', status: 'ACTIVE' }] });
  const selected = selectRuntimeCatalog(context, { profile: 'standard', providers: ['google'] });
  const input = { provider: 'google', account_id: '1234567890', limit: 1 };
  await expect(selected.registry.call('campaigns_list', input, selected.ctx)).resolves.toEqual({
    provider: 'google', account_id: '1234567890', campaigns: [{ id: '1', name: 'Search', status: 'ENABLED' }], truncated: true,
  });
  expect(googleRead).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    customer_id: '1234567890', resource: 'campaign', fields: ['campaign.id', 'campaign.name', 'campaign.status'], limit: 2,
  }));
  await expect(selected.registry.call('campaigns_list', { ...input, provider: 'meta' }, selected.ctx)).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  expect(metaRead).not.toHaveBeenCalled();
  await expect(context.registry.call('campaigns_list', { ...input, provider: 'meta' }, context.ctx)).resolves.toMatchObject({
    campaigns: [{ id: '3', name: 'Meta', status: 'ACTIVE' }], truncated: false,
  });
  const unity = context.ctx.providers.get('unity') as AdProvider & { listCampaigns(): Promise<unknown> };
  const unityRead = vi.spyOn(unity, 'listCampaigns').mockResolvedValue({ currency: 'USD', items: [
    { campaign_id: '50ed569d57fe1f324a15fbf7', name: 'Install campaign', status: 'paused' },
    { campaign_id: '50eeb7339e10c9d21c0225cb', name: 'Second', status: 'active' },
  ] });
  await expect(context.registry.call('campaigns_list', { ...input, provider: 'unity' }, context.ctx)).resolves.toEqual({
    provider: 'unity', account_id: '1234567890', campaigns: [{ id: '50ed569d57fe1f324a15fbf7', name: 'Install campaign', status: 'paused' }], truncated: true,
  });
  expect(unityRead).toHaveBeenCalledExactlyOnceWith('1234567890', expect.objectContaining({ limit: 2 }));
});

const budgetCases = [
  ['amazon', 'campaign_id', 'daily_budget', 50, {}],
  ['apple', 'campaign_id', 'daily_budget', 50, {}],
  ['ebay', 'campaign_id', 'budget_micros', 50_000_000, {}],
  ['google', 'campaign_id', 'daily_budget_micros', 50_000_000, {}],
  ['gravity', 'campaign_id', 'budget_micros', 50_000_000, { field: 'daily_budget' }],
  ['linkedin', 'campaign_id', 'budget_micros', 50_000_000, { budget_type: 'DAILY' }],
  ['meta', 'object_id', 'daily_budget_cents', 5000, {}],
  ['microsoft', 'campaign_id', 'daily_budget', 50, {}],
  ['openai', 'campaign_id', 'budget_micros', 50_000_000, { field: 'daily_spend_limit_micros' }],
  ['pinterest', 'campaign_id', 'budget_micros', 50_000_000, {}],
  ['reddit', 'campaign_id', 'budget_micros', 50_000_000, { budget_type: 'DAILY_SPEND' }],
  ['snapchat', 'campaign_id', 'budget_micros', 50_000_000, { field: 'daily_budget_micro' }],
  ['tiktok', 'campaign_id', 'budget', 50, {}],
  ['unity', 'campaign_id', 'daily_budget_micros', 50_000_000, {}],
  ['x', 'campaign_id', 'budget_micros', 50_000_000, { budget_type: 'DAILY' }],
] as const;

it.each(budgetCases)('translates shared campaign_set_budget into the real %s budget schema before preview', async (provider, idField, amountField, converted, extra) => {
  const context = await runtime();
  const selected = selectRuntimeCatalog(context, { profile: 'standard', providers: [provider] });
  const adapter = context.ctx.providers.get(provider);
  const call = vi.spyOn(adapter, 'previewWrite').mockResolvedValue(preview);
  const apply = vi.spyOn(adapter, 'applyWrite');
  const id = '1234567890';
  const campaignId = campaignIdFor(provider, id);
  if (provider === 'meta') vi.spyOn(adapter, 'listAccounts').mockResolvedValue([{ provider: 'meta', id, name: 'EUR', currency: 'EUR' }]);
  await expect(selected.registry.call('campaign_set_budget', {
    provider, account_id: id, campaign_id: campaignId, daily_budget: 50,
  }, selected.ctx)).resolves.toMatchObject({ status: 'pending_validation' });
  expect(call).toHaveBeenLastCalledWith(expect.objectContaining({
    tool: provider + '_set_budget',
    accountId: id,
    payload: { [idField]: campaignId, [amountField]: converted, ...extra },
  }), expect.any(Object));
  expect(apply).not.toHaveBeenCalled();
});

it('rejects sub-cent precision on cent/whole-cent providers and binds budget approvals strictly', async () => {
  const context = await runtime();
  const meta = context.ctx.providers.get('meta');
  vi.spyOn(meta, 'previewWrite').mockResolvedValue(preview);
  vi.spyOn(meta, 'listAccounts').mockResolvedValue([{ provider: 'meta', id: '1234567890', name: 'EUR', currency: 'EUR' }]);
  const apply = vi.spyOn(meta, 'applyWrite').mockResolvedValue({ applied: true, resourceIds: ['1234'] });

  await expect(context.registry.call('campaign_set_budget', {
    provider: 'meta', account_id: '1234567890', campaign_id: '1234', daily_budget: 10.005,
  }, context.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(context.registry.call('campaign_set_budget', {
    provider: 'gravity', account_id: '1234567890', campaign_id: '1234', daily_budget: 10.005,
  }, context.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT' });

  const args = { provider: 'meta', account_id: '1234567890', campaign_id: '1234', daily_budget: 25.5 };
  const result = await context.registry.call('campaign_set_budget', args, context.ctx) as { pending_operation_id: string };
  const approved = { ...args, pending_operation_id: result.pending_operation_id };
  for (const change of [{ provider: 'google' }, { account_id: '1111111111' }, { campaign_id: '9999' }, { daily_budget: 26 }]) {
    await expect(context.registry.call('campaign_set_budget', { ...approved, ...change }, context.ctx)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  }
  await expect(context.registry.call('meta_set_budget', {
    account_id: args.account_id, object_id: args.campaign_id, daily_budget_cents: 2550, pending_operation_id: result.pending_operation_id,
  }, context.ctx)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  expect(apply).not.toHaveBeenCalled();
  await expect(context.registry.call('campaign_set_budget', approved, context.ctx)).resolves.toMatchObject({ status: 'applied' });
  expect(apply).toHaveBeenCalledTimes(1);

  // Spotify budgets live on ad sets and remain on spotify_set_budget in Standard.
  const spotifyStandard = selectRuntimeCatalog(context, { profile: 'standard', providers: ['spotify'] });
  expect(spotifyStandard.registry.list().map(t => t.name)).toContain('spotify_set_budget');
  expect(spotifyStandard.registry.list().map(t => t.name)).not.toContain('campaign_set_budget');
});

const totalBudgetCases = [
  ['gravity', 'campaign_id', 'budget_micros', 75_000_000, { field: 'total_budget' }],
  ['linkedin', 'campaign_id', 'budget_micros', 75_000_000, { budget_type: 'TOTAL' }],
  ['openai', 'campaign_id', 'budget_micros', 75_000_000, { field: 'lifetime_spend_limit_micros' }],
  ['reddit', 'campaign_id', 'budget_micros', 75_000_000, { budget_type: 'LIFETIME_SPEND' }],
  ['snapchat', 'campaign_id', 'budget_micros', 75_000_000, { field: 'lifetime_spend_cap_micro' }],
  ['x', 'campaign_id', 'budget_micros', 75_000_000, { budget_type: 'TOTAL' }],
] as const;

it.each(totalBudgetCases)('translates shared campaign_set_budget total_budget into the real %s schema before preview', async (provider, idField, amountField, converted, extra) => {
  const context = await runtime();
  const selected = selectRuntimeCatalog(context, { profile: 'full', providers: [provider] });
  expect(selected.registry.list().map(t => t.name)).not.toContain(provider + '_set_budget');
  const adapter = context.ctx.providers.get(provider);
  const call = vi.spyOn(adapter, 'previewWrite').mockResolvedValue(preview);
  const apply = vi.spyOn(adapter, 'applyWrite');
  const id = '1234567890';
  await expect(selected.registry.call('campaign_set_budget', {
    provider, account_id: id, campaign_id: id, total_budget: 75,
  }, selected.ctx)).resolves.toMatchObject({ status: 'pending_validation' });
  expect(call).toHaveBeenLastCalledWith(expect.objectContaining({
    tool: provider + '_set_budget',
    accountId: id,
    payload: { [idField]: id, [amountField]: converted, ...extra },
  }), expect.any(Object));
  expect(apply).not.toHaveBeenCalled();
});

it('validates daily_budget vs total_budget exclusivity, rejects unsupported total budgets, and binds total vs daily approvals', async () => {
  const context = await runtime();
  const reddit = context.ctx.providers.get('reddit');
  vi.spyOn(reddit, 'previewWrite').mockResolvedValue(preview);
  const apply = vi.spyOn(reddit, 'applyWrite').mockResolvedValue({ applied: true, resourceIds: ['1234'] });

  await expect(context.registry.call('campaign_set_budget', {
    provider: 'reddit', account_id: '1234567890', campaign_id: '1234',
  }, context.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(context.registry.call('campaign_set_budget', {
    provider: 'reddit', account_id: '1234567890', campaign_id: '1234', daily_budget: 10, total_budget: 50,
  }, context.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  for (const provider of ['apple', 'google', 'microsoft', 'pinterest', 'tiktok'] as const) {
    await expect(context.registry.call('campaign_set_budget', {
      provider, account_id: '1234567890', campaign_id: '1234', total_budget: 50,
    }, context.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('daily_budget') });
  }
  await expect(context.registry.call('campaign_set_budget', {
    provider: 'meta', account_id: '1234567890', campaign_id: '1234', total_budget: 50,
  }, context.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('meta_set_lifetime_budget') });

  const args = { provider: 'reddit', account_id: '1234567890', campaign_id: '1234', total_budget: 50 };
  const result = await context.registry.call('campaign_set_budget', args, context.ctx) as { pending_operation_id: string };
  await expect(context.registry.call('campaign_set_budget', {
    provider: 'reddit', account_id: '1234567890', campaign_id: '1234', daily_budget: 50, pending_operation_id: result.pending_operation_id,
  }, context.ctx)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  expect(apply).not.toHaveBeenCalled();
  await expect(context.registry.call('campaign_set_budget', { ...args, pending_operation_id: result.pending_operation_id }, context.ctx))
    .resolves.toMatchObject({ status: 'applied' });
  expect(apply).toHaveBeenCalledTimes(1);

  // Full profile excludes duplicate native status/budget writes while delegating shared calls cleanly.
  const full = selectRuntimeCatalog(context, { profile: 'full', providers: null });
  const fullNames = full.registry.list().map(t => t.name);
  expect(fullNames).toEqual(expect.arrayContaining([
    'campaigns_list', 'campaign_set_status', 'campaign_set_budget',
    'meta_list_campaigns', 'meta_set_budget', 'meta_set_lifetime_budget',
    'linkedin_set_campaign_status', 'spotify_set_budget',
  ]));
  expect(fullNames).not.toContain('google_set_budget');
  expect(fullNames).not.toContain('meta_set_campaign_status');
  await expect(full.registry.call('campaign_set_budget', {
    provider: 'reddit', account_id: '1234567890', campaign_id: '1234', total_budget: 75,
  }, full.ctx)).resolves.toMatchObject({ status: 'pending_validation' });

  const google = context.ctx.providers.get('google');
  vi.spyOn(google, 'report').mockResolvedValue({ rows: [{
    provider: 'google',
    accountId: '1234567890',
    entity: { level: 'campaign', id: 'c1', name: 'Zero Conv', status: 'ENABLED' },
    metrics: { spend: 500, conversions: 0, impressions: 1000, clicks: 50 },
  }] });
  for (const profile of ['standard', 'full'] as const) {
    const scoped = selectRuntimeCatalog(context, { profile, providers: ['google'] });
    const audited = await scoped.registry.call('audit_preview', { provider: 'google' }, scoped.ctx) as { findings: Array<{ proposedAction?: { tool: string } }> };
    expect(audited.findings[0]?.proposedAction).toMatchObject({ tool: 'campaign_set_status' });
  }
});

it('refuses Meta shared budgets when the account currency has no cent minor unit', async () => {
  const context = await runtime();
  const meta = context.ctx.providers.get('meta');
  const call = vi.spyOn(meta, 'previewWrite').mockResolvedValue(preview);
  for (const accounts of [
    [{ provider: 'meta', id: '1234567890', name: 'JPY', currency: 'JPY' }],
    [{ provider: 'meta', id: '1234567890', name: 'HUF', currency: 'HUF' }],
    [{ provider: 'meta', id: '1234567890', name: 'Unknown' }],
    [],
  ]) {
    vi.spyOn(meta, 'listAccounts').mockResolvedValue(accounts);
    await expect(context.registry.call('campaign_set_budget', {
      provider: 'meta', account_id: 'act_1234567890', campaign_id: '1234', daily_budget: 5000,
    }, context.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('meta_set_budget') });
  }
  expect(call).not.toHaveBeenCalled();
  const standard = selectRuntimeCatalog(context, { profile: 'standard', providers: ['meta'] });
  expect(standard.registry.list().map(t => t.name)).toEqual(expect.arrayContaining(['campaign_set_budget', 'meta_set_budget']));
});
