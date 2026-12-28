import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, classifyTool, createContext, selectRuntimeCatalog, withProjectRouting, type AdProvider } from '@adport/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { providerModules } from './provider-fixtures.js';
import { createMcpServer } from '../src/index.js';
import { connect } from './widget-harness.js';

const preview = { summary: 'Campaign status', changes: [], coercions: [], budgetDeltas: [], serverValidated: false };
const campaignCases = [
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
  ['x', 'status', 'ACTIVE', 'PAUSED'],
] as const;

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
  const args = { provider, account_id: id, campaign_id: id };
  await expect(selected.registry.call('campaign_set_status', { ...args, status: 'paused' }, selected.ctx)).resolves.toMatchObject({ status: 'pending_validation' });
  const identifiers = provider === 'tiktok' ? { campaign_ids: [id] } : { campaign_id: id };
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
  const client = await connect(server);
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
});

it('normalizes campaign inventory through the scoped native reads, including GAQL and native IDs', async () => {
  const context = await runtime();
  const google = context.ctx.providers.get('google') as AdProvider & { gaqlSearch(): Promise<unknown> };
  const meta = context.ctx.providers.get('meta') as AdProvider & { listCampaigns(): Promise<unknown> };
  const googleRead = vi.spyOn(google, 'gaqlSearch').mockResolvedValue({ rows: [
    { campaign: { id: '1', name: 'Search', status: 'ENABLED' } },
    { campaign: { id: '2', name: 'Brand', status: 'PAUSED' } },
  ] });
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
});

it.each([{ total: 100, truncated: false }, { total: 101, truncated: true }])('lists 100 of $total TikTok campaigns and says whether more exist', async ({ total, truncated }) => {
  const context = await runtime();
  const tiktok = context.ctx.providers.get('tiktok') as unknown as { campaigns(input: { page_size: number }): Promise<object> };
  vi.spyOn(tiktok, 'campaigns').mockImplementation(async ({ page_size }) => ({
    campaigns: Array.from({ length: Math.min(total, page_size) }, (_, index) => ({ campaign_id: String(index + 1), campaign_name: 'Launch', operation_status: 'ENABLE' })), truncated: total > page_size,
  }));
  const result = await context.registry.call('campaigns_list', { provider: 'tiktok', account_id: '7000000001', limit: 100 }, context.ctx) as { campaigns: object[]; truncated: boolean };
  expect([result.campaigns.length, result.truncated]).toEqual([100, truncated]);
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

  // Spotify budgets live on ad sets and are unified under ad_group_set_budget in Standard and Full.
  const spotifyStandard = selectRuntimeCatalog(context, { profile: 'standard', providers: ['spotify'] });
  expect(spotifyStandard.registry.list().map(t => t.name)).not.toContain('campaign_set_budget');
});

const renameCases = [
  ['campaign', 'apple', 'apple_rename_campaign', 'campaign_id'], ['campaign', 'ebay', 'ebay_rename_campaign', 'campaign_id'],
  ['campaign', 'google', 'google_rename_campaign', 'campaign_id'], ['campaign', 'gravity', 'gravity_rename_campaign', 'campaign_id'],
  ['campaign', 'linkedin', 'linkedin_update_campaign', 'campaign_id'], ['campaign', 'meta', 'meta_update_campaign', 'campaign_id'],
  ['campaign', 'microsoft', 'microsoft_rename_campaign', 'campaign_id'], ['campaign', 'openai', 'openai_rename_campaign', 'campaign_id'],
  ['campaign', 'pinterest', 'pinterest_rename_campaign', 'campaign_id'], ['campaign', 'reddit', 'reddit_rename_campaign', 'campaign_id'],
  ['campaign', 'snapchat', 'snapchat_rename_campaign', 'campaign_id'], ['campaign', 'spotify', 'spotify_rename_campaign', 'campaign_id'],
  ['campaign', 'tiktok', 'tiktok_rename_campaign', 'campaign_id'], ['campaign', 'x', 'x_rename_campaign', 'campaign_id'],
  ['ad_group', 'apple', 'apple_rename_ad_group', 'ad_group_id'], ['ad_group', 'google', 'google_rename_ad_group', 'ad_group_id'],
  ['ad_group', 'gravity', 'gravity_rename_ad_group', 'ad_group_id'], ['ad_group', 'meta', 'meta_update_ad_set', 'ad_set_id'],
  ['ad_group', 'microsoft', 'microsoft_update_ad_group', 'ad_group_id'], ['ad_group', 'openai', 'openai_rename_ad_group', 'ad_group_id'],
  ['ad_group', 'pinterest', 'pinterest_update_ad_group', 'ad_group_id'], ['ad_group', 'reddit', 'reddit_update_ad_group', 'ad_group_id'],
  ['ad_group', 'snapchat', 'snapchat_update_adsquad', 'ad_squad_id'], ['ad_group', 'spotify', 'spotify_rename_ad_set', 'ad_set_id'],
  ['ad_group', 'tiktok', 'tiktok_rename_ad_group', 'ad_group_id'], ['ad_group', 'x', 'x_update_line_item', 'line_item_id'],
] as const;

it.each(renameCases)('sends a shared %s rename on %s through %s', async (level, provider, tool, idField) => {
  const context = await runtime(), selected = selectRuntimeCatalog(context, { profile: 'standard', providers: [provider] });
  const adapter = context.ctx.providers.get(provider), id = provider === 'spotify' ? '9a7b6c5d-4e3f-4b21-8c99-bf1c2a3d4e5f' : '1234567890';
  const call = vi.spyOn(adapter, 'previewWrite').mockResolvedValue(preview), apply = vi.spyOn(adapter, 'applyWrite').mockResolvedValue({ applied: true, resourceIds: [id] });
  const parent = level === 'ad_group' && provider === 'microsoft' ? { campaign_id: '55' } : {};
  const args = { provider, account_id: id, [`${level}_id`]: id, ...parent, name: '  New name ' };
  const pending = await selected.registry.call(`${level}_rename`, args, selected.ctx) as { pending_operation_id: string };
  const native = { tool, accountId: id, kind: 'update', payload: { [idField]: id, ...parent, name: 'New name' } };
  expect(call).toHaveBeenLastCalledWith(expect.objectContaining(native), expect.any(Object));
  expect(apply).not.toHaveBeenCalled();
  const approved = { ...args, pending_operation_id: pending.pending_operation_id };
  await expect(selected.registry.call(`${level}_rename`, { ...approved, name: 'Another name' }, selected.ctx)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  await expect(selected.registry.call(`${level}_rename`, approved, selected.ctx)).resolves.toMatchObject({ status: 'applied' });
  expect(apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(native), expect.any(Object));

  // A pure rename tool is replaced by the shared one; tools that also edit other settings stay listed.
  const listed = selectRuntimeCatalog(context, { profile: 'full', providers: [provider] }).registry.list().map(entry => entry.name);
  expect(listed.includes(tool)).toBe(/_update_/.test(tool) && provider !== 'meta');
});

it('applies the rules of each platform to shared renames', async () => {
  const context = await runtime(), rename = (input: Record<string, unknown>, tool = 'campaign_rename') => context.registry.call(tool, { account_id: '1234567890', campaign_id: '1234567890', ...input }, context.ctx);
  const calls = ['microsoft', 'reddit', 'ebay'].map(id => vi.spyOn(context.ctx.providers.get(id), 'previewWrite'));
  await expect(rename({ provider: 'microsoft', name: 'x'.repeat(129) })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(rename({ provider: 'reddit', name: 'ab' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(rename({ provider: 'ebay', name: 'a <b>' })).rejects.toThrow('eBay does not allow < or >');
  await expect(rename({ provider: 'ebay', name: 'two\nlines' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(context.registry.call('ad_group_rename', { provider: 'microsoft', account_id: '1234567890', ad_group_id: '1', name: 'New' }, context.ctx)).rejects.toThrow('requires campaign_id');
  for (const call of calls) expect(call).not.toHaveBeenCalled();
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
  for (const provider of ['apple', 'google', 'microsoft'] as const) {
    await expect(context.registry.call('campaign_set_budget', {
      provider, account_id: '1234567890', campaign_id: '1234', total_budget: 50,
    }, context.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('daily_budget') });
  }
  const meta = context.ctx.providers.get('meta');
  vi.spyOn(meta, 'listAccounts').mockResolvedValue([{ provider: 'meta', id: '1234567890', name: 'USD', currency: 'USD' }]);
  const metaCall = vi.spyOn(meta, 'previewWrite').mockResolvedValue(preview);
  await expect(context.registry.call('campaign_set_budget', {
    provider: 'meta', account_id: '1234567890', campaign_id: '1234', total_budget: 50,
  }, context.ctx)).resolves.toMatchObject({ status: 'pending_validation' });
  expect(metaCall).toHaveBeenLastCalledWith(expect.objectContaining({
    tool: 'meta_set_lifetime_budget',
    accountId: '1234567890',
    payload: { object_id: '1234', lifetime_budget_cents: 5000 },
  }), expect.any(Object));

  const args = { provider: 'reddit', account_id: '1234567890', campaign_id: '1234', total_budget: 50 };
  const result = await context.registry.call('campaign_set_budget', args, context.ctx) as { pending_operation_id: string };
  await expect(context.registry.call('campaign_set_budget', {
    provider: 'reddit', account_id: '1234567890', campaign_id: '1234', daily_budget: 50, pending_operation_id: result.pending_operation_id,
  }, context.ctx)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  expect(apply).not.toHaveBeenCalled();
  await expect(context.registry.call('campaign_set_budget', { ...args, pending_operation_id: result.pending_operation_id }, context.ctx))
    .resolves.toMatchObject({ status: 'applied' });
  expect(apply).toHaveBeenCalledTimes(1);

  // Full profile excludes duplicate native status/budget writes while keeping Meta minor-unit tools for zero-decimal currencies.
  const full = selectRuntimeCatalog(context, { profile: 'full', providers: null });
  const fullNames = full.registry.list().map(t => t.name);
  expect(fullNames).toEqual(expect.arrayContaining([
    'campaigns_list', 'campaign_set_status', 'campaign_set_budget', 'ad_group_set_budget',
    'meta_list_campaigns', 'meta_set_budget', 'meta_set_lifetime_budget',
    'linkedin_set_campaign_status',
  ]));
  expect(fullNames).not.toContain('google_set_budget');
  expect(fullNames).not.toContain('meta_set_campaign_status');
  expect(fullNames).not.toContain('spotify_set_budget');
  expect(fullNames).not.toContain('tiktok_set_ad_group_budget');
  expect(fullNames).not.toContain('x_set_line_item_budget');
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
  const standardNames = standard.registry.list().map(t => t.name);
  expect(standardNames).toEqual(expect.arrayContaining(['campaign_set_budget', 'ad_group_set_budget', 'ads_list']));
  expect(standardNames).not.toContain('meta_list_ads');
  const full = selectRuntimeCatalog(context, { profile: 'full', providers: ['meta'] });
  expect(full.registry.list().map(t => t.name)).toEqual(expect.arrayContaining(['campaign_set_budget', 'ad_group_set_budget', 'meta_set_budget', 'meta_set_lifetime_budget', 'meta_list_ads']));
});

const budgetCases = [
  ['campaign', 'standard', 'apple', 'apple_set_budget', 'campaign_id', 'daily_budget', 50, {}, { daily_budget: 50 }],
  ['campaign', 'standard', 'ebay', 'ebay_set_budget', 'campaign_id', 'budget_micros', 50_000_000, {}, { daily_budget: 50 }],
  ['campaign', 'standard', 'google', 'google_set_budget', 'campaign_id', 'daily_budget_micros', 50_000_000, {}, { daily_budget: 50 }],
  ['campaign', 'standard', 'gravity', 'gravity_set_budget', 'campaign_id', 'budget_micros', 50_000_000, { field: 'daily_budget' }, { daily_budget: 50 }],
  ['campaign', 'standard', 'linkedin', 'linkedin_set_budget', 'campaign_id', 'budget_micros', 50_000_000, { budget_type: 'DAILY' }, { daily_budget: 50 }],
  ['campaign', 'standard', 'meta', 'meta_set_budget', 'object_id', 'daily_budget_cents', 5000, {}, { daily_budget: 50 }],
  ['campaign', 'standard', 'microsoft', 'microsoft_set_budget', 'campaign_id', 'daily_budget', 50, {}, { daily_budget: 50 }],
  ['campaign', 'standard', 'openai', 'openai_set_budget', 'campaign_id', 'budget_micros', 50_000_000, { field: 'daily_spend_limit_micros' }, { daily_budget: 50 }],
  ['campaign', 'standard', 'pinterest', 'pinterest_set_budget', 'campaign_id', 'budget_micros', 50_000_000, {}, { daily_budget: 50 }],
  ['campaign', 'standard', 'reddit', 'reddit_set_budget', 'campaign_id', 'budget_micros', 50_000_000, { budget_type: 'DAILY_SPEND' }, { daily_budget: 50 }],
  ['campaign', 'standard', 'snapchat', 'snapchat_set_budget', 'campaign_id', 'budget_micros', 50_000_000, { field: 'daily_budget_micro' }, { daily_budget: 50 }],
  ['campaign', 'standard', 'tiktok', 'tiktok_set_budget', 'campaign_id', 'budget', 50, {}, { daily_budget: 50 }],
  ['campaign', 'standard', 'x', 'x_set_budget', 'campaign_id', 'budget_micros', 50_000_000, { budget_type: 'DAILY' }, { daily_budget: 50 }],
  ['campaign', 'full', 'gravity', 'gravity_set_budget', 'campaign_id', 'budget_micros', 75_000_000, { field: 'total_budget' }, { total_budget: 75 }],
  ['campaign', 'full', 'linkedin', 'linkedin_set_budget', 'campaign_id', 'budget_micros', 75_000_000, { budget_type: 'TOTAL' }, { total_budget: 75 }],
  ['campaign', 'full', 'openai', 'openai_set_budget', 'campaign_id', 'budget_micros', 75_000_000, { field: 'lifetime_spend_limit_micros' }, { total_budget: 75 }],
  ['campaign', 'full', 'reddit', 'reddit_set_budget', 'campaign_id', 'budget_micros', 75_000_000, { budget_type: 'LIFETIME_SPEND' }, { total_budget: 75 }],
  ['campaign', 'full', 'snapchat', 'snapchat_set_budget', 'campaign_id', 'budget_micros', 75_000_000, { field: 'lifetime_spend_cap_micro' }, { total_budget: 75 }],
  ['campaign', 'full', 'x', 'x_set_budget', 'campaign_id', 'budget_micros', 75_000_000, { budget_type: 'TOTAL' }, { total_budget: 75 }],
  ['ad_group', 'standard', 'meta', 'meta_set_budget', 'object_id', 'daily_budget_cents', 2550, {}, { daily_budget: 25.5 }],
  ['ad_group', 'standard', 'meta', 'meta_set_lifetime_budget', 'object_id', 'lifetime_budget_cents', 50000, {}, { total_budget: 500 }],
  ['ad_group', 'standard', 'pinterest', 'pinterest_set_ad_group_budget', 'ad_group_id', 'budget_micros', 30_000_000, {}, { daily_budget: 30 }],
  ['ad_group', 'standard', 'reddit', 'reddit_set_ad_group_budget', 'ad_group_id', 'budget_micros', 40_000_000, {}, { total_budget: 40 }],
  ['ad_group', 'standard', 'snapchat', 'snapchat_set_adsquad_budget', 'ad_squad_id', 'budget_micros', 20_000_000, {}, { daily_budget: 20 }],
  ['ad_group', 'standard', 'spotify', 'spotify_set_budget', 'ad_set_id', 'budget_micros', 15_000_000, {}, { total_budget: 15 }],
  ['ad_group', 'standard', 'tiktok', 'tiktok_set_ad_group_budget', 'ad_group_id', 'budget', 50, {}, { daily_budget: 50 }],
  ['ad_group', 'standard', 'x', 'x_set_line_item_budget', 'line_item_id', 'budget_micros', 12_000_000, { budget_type: 'DAILY' }, { daily_budget: 12 }],
  ['ad_group', 'standard', 'x', 'x_set_line_item_budget', 'line_item_id', 'budget_micros', 90_000_000, { budget_type: 'TOTAL' }, { total_budget: 90 }],
] as const;

it.each(budgetCases)('translates a shared %s budget (%s profile) on %s into %s before preview', async (level, profile, provider, nativeTool, idField, amountField, converted, extra, budgetInput) => {
  const context = await runtime();
  const selected = selectRuntimeCatalog(context, { profile, providers: [provider] });
  const names = selected.registry.list().map(t => t.name);
  expect(names).toContain(`${level}_set_budget`);
  expect(names).not.toContain(nativeTool);
  const adapter = context.ctx.providers.get(provider);
  if (provider === 'meta') {
    vi.spyOn(adapter, 'listAccounts').mockResolvedValue([{ provider: 'meta', id: '1234567890', name: 'USD', currency: 'USD' }]);
  }
  const call = vi.spyOn(adapter, 'previewWrite').mockResolvedValue(preview);
  const apply = vi.spyOn(adapter, 'applyWrite');
  const id = provider === 'spotify' ? '11111111-1111-4111-8111-111111111111' : '1234567890';
  await expect(selected.registry.call(`${level}_set_budget`, {
    provider, account_id: id, [`${level}_id`]: id, ...budgetInput,
  }, selected.ctx)).resolves.toMatchObject({ status: 'pending_validation' });
  expect(call).toHaveBeenLastCalledWith(expect.objectContaining({
    tool: nativeTool,
    accountId: id,
    payload: { [idField]: id, [amountField]: converted, ...extra },
  }), expect.any(Object));
  expect(apply).not.toHaveBeenCalled();
});

it('binds ad_group_set_budget approvals and enforces Meta cent currency checks', async () => {
  const context = await runtime();
  const meta = context.ctx.providers.get('meta');
  vi.spyOn(meta, 'listAccounts').mockResolvedValue([{ provider: 'meta', id: '1234567890', name: 'EUR', currency: 'EUR' }]);
  vi.spyOn(meta, 'previewWrite').mockResolvedValue(preview);
  const apply = vi.spyOn(meta, 'applyWrite').mockResolvedValue({ applied: true, resourceIds: ['55'] });
  const args = { provider: 'meta', account_id: '1234567890', ad_group_id: '55', total_budget: 250 };
  const result = await context.registry.call('ad_group_set_budget', args, context.ctx) as { pending_operation_id: string };
  await expect(context.registry.call('ad_group_set_budget', { ...args, daily_budget: 250, total_budget: undefined, pending_operation_id: result.pending_operation_id }, context.ctx))
    .rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  await expect(context.registry.call('ad_group_set_budget', { ...args, pending_operation_id: result.pending_operation_id }, context.ctx))
    .resolves.toMatchObject({ status: 'applied' });
  expect(apply).toHaveBeenCalledTimes(1);

  vi.spyOn(meta, 'listAccounts').mockResolvedValue([{ provider: 'meta', id: '1234567890', name: 'JPY', currency: 'JPY' }]);
  await expect(context.registry.call('ad_group_set_budget', {
    provider: 'meta', account_id: '1234567890', ad_group_id: '55', total_budget: 5000,
  }, context.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('meta_set_lifetime_budget') });
});

const statusCases = [
  ['ad_group', 'apple', 'apple_set_ad_group_status', 'ad_group_id', 'status', 'ENABLED', 'PAUSED', null],
  ['ad_group', 'google', 'google_set_ad_group_status', 'ad_group_id', 'status', 'ENABLED', 'PAUSED', null],
  ['ad_group', 'gravity', 'gravity_set_ad_group_status', 'ad_group_id', 'status', 'active', 'paused', null],
  ['ad_group', 'meta', 'meta_set_ad_set_status', 'ad_set_id', 'status', 'ACTIVE', 'PAUSED', null],
  ['ad_group', 'microsoft', 'microsoft_set_ad_group_status', 'ad_group_id', 'status', 'Active', 'Paused', 'campaign_id'],
  ['ad_group', 'openai', 'openai_set_ad_group_status', 'ad_group_id', 'status', 'active', 'paused', null],
  ['ad_group', 'pinterest', 'pinterest_set_ad_group_status', 'ad_group_id', 'status', 'ACTIVE', 'PAUSED', null],
  ['ad_group', 'reddit', 'reddit_set_ad_group_status', 'ad_group_id', 'configured_status', 'ACTIVE', 'PAUSED', null],
  ['ad_group', 'snapchat', 'snapchat_set_adsquad_status', 'ad_squad_id', 'status', 'ACTIVE', 'PAUSED', null],
  ['ad_group', 'tiktok', 'tiktok_set_ad_group_status', 'ad_group_ids', 'operation_status', 'ENABLE', 'DISABLE', null],
  ['ad_group', 'spotify', 'spotify_set_ad_set_delivery', 'ad_set_id', 'delivery', 'ON', 'OFF', null],
  ['ad_group', 'x', 'x_set_line_item_status', 'line_item_id', 'status', 'ACTIVE', 'PAUSED', null],
  ['ad', 'apple', 'apple_set_ad_status', 'ad_id', 'status', 'ENABLED', 'PAUSED', null],
  ['ad', 'google', 'google_set_ad_status', 'ad_id', 'status', 'ENABLED', 'PAUSED', 'ad_group_id'],
  ['ad', 'gravity', 'gravity_set_ad_status', 'ad_id', 'status', 'active', 'paused', null],
  ['ad', 'meta', 'meta_set_ad_status', 'ad_id', 'status', 'ACTIVE', 'PAUSED', null],
  ['ad', 'openai', 'openai_set_ad_status', 'ad_id', 'status', 'active', 'paused', null],
  ['ad', 'pinterest', 'pinterest_set_ad_status', 'ad_id', 'status', 'ACTIVE', 'PAUSED', null],
  ['ad', 'reddit', 'reddit_set_ad_status', 'ad_id', 'configured_status', 'ACTIVE', 'PAUSED', null],
  ['ad', 'snapchat', 'snapchat_set_ad_status', 'ad_id', 'status', 'ACTIVE', 'PAUSED', null],
  ['ad', 'spotify', 'spotify_set_ad_delivery', 'ad_id', 'delivery', 'ON', 'OFF', null],
  ['ad', 'tiktok', 'tiktok_set_ad_status', 'ad_ids', 'operation_status', 'ENABLE', 'DISABLE', null],
] as const;

it.each(statusCases)('translates a shared %s status on %s into %s before preview', async (level, provider, nativeTool, idField, field, active, paused, parentField) => {
  const context = await runtime();
  const selected = selectRuntimeCatalog(context, { profile: 'standard', providers: [provider] });
  expect(selected.registry.list().map(t => t.name)).toContain(`${level}_set_status`);
  expect(selected.registry.list().map(t => t.name)).not.toContain(nativeTool);
  const adapter = context.ctx.providers.get(provider);
  const call = vi.spyOn(adapter, 'previewWrite').mockResolvedValue(preview);
  const apply = vi.spyOn(adapter, 'applyWrite');
  const id = provider === 'spotify' ? '11111111-1111-4111-8111-111111111111' : '1234567890';
  const parent = parentField ? { [parentField]: '999' } : {};
  const baseArgs = { provider, account_id: id, [`${level}_id`]: id, ...parent };
  if (parentField) {
    await expect(selected.registry.call(`${level}_set_status`, { provider, account_id: id, [`${level}_id`]: id, status: 'paused' }, selected.ctx))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining(parentField) });
  }
  await expect(selected.registry.call(`${level}_set_status`, { ...baseArgs, status: 'paused' }, selected.ctx))
    .resolves.toMatchObject({ status: 'pending_validation' });
  const expectedId = provider === 'tiktok' ? { [idField]: [id] } : { [idField]: id };
  expect(call).toHaveBeenLastCalledWith(expect.objectContaining({
    tool: nativeTool,
    accountId: id,
    payload: { ...expectedId, ...parent, [field]: paused },
  }), expect.any(Object));
  await selected.registry.call(`${level}_set_status`, { ...baseArgs, status: 'active' }, selected.ctx);
  expect(call).toHaveBeenLastCalledWith(expect.objectContaining({
    payload: { ...expectedId, ...parent, [field]: active },
  }), expect.any(Object));
  expect(apply).not.toHaveBeenCalled();
});

it('binds ad_group_set_status and ad_set_status approvals strictly', async () => {
  const context = await runtime();
  const meta = context.ctx.providers.get('meta');
  vi.spyOn(meta, 'previewWrite').mockResolvedValue(preview);
  const apply = vi.spyOn(meta, 'applyWrite').mockResolvedValue({ applied: true, resourceIds: ['55'] });

  const groupArgs = { provider: 'meta', account_id: '1234567890', ad_group_id: '55', status: 'paused' };
  const groupPreview = await context.registry.call('ad_group_set_status', groupArgs, context.ctx) as { pending_operation_id: string };
  await expect(context.registry.call('ad_group_set_status', { ...groupArgs, status: 'active', pending_operation_id: groupPreview.pending_operation_id }, context.ctx))
    .rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  await expect(context.registry.call('meta_set_ad_set_status', { account_id: groupArgs.account_id, ad_set_id: '55', status: 'PAUSED', pending_operation_id: groupPreview.pending_operation_id }, context.ctx))
    .rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  await expect(context.registry.call('ad_group_set_status', { ...groupArgs, pending_operation_id: groupPreview.pending_operation_id }, context.ctx))
    .resolves.toMatchObject({ status: 'applied' });

  const adArgs = { provider: 'meta', account_id: '1234567890', ad_id: '88', status: 'paused' };
  const adPreview = await context.registry.call('ad_set_status', adArgs, context.ctx) as { pending_operation_id: string };
  await expect(context.registry.call('ad_set_status', { ...adArgs, ad_id: '89', pending_operation_id: adPreview.pending_operation_id }, context.ctx))
    .rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
  await expect(context.registry.call('ad_set_status', { ...adArgs, pending_operation_id: adPreview.pending_operation_id }, context.ctx))
    .resolves.toMatchObject({ status: 'applied' });
  expect(apply).toHaveBeenCalledTimes(2);
});

it('sends the parents Microsoft and eBay need for an ad status and lets LinkedIn only pause', async () => {
  const context = await runtime();
  const microsoft = vi.spyOn(context.ctx.providers.get('microsoft'), 'previewWrite').mockResolvedValue(preview);
  const ad = { provider: 'microsoft', account_id: '1', ad_id: '30', status: 'paused' };
  await expect(context.registry.call('ad_set_status', { ...ad, ad_group_id: '20' }, context.ctx)).rejects.toThrow(/campaign_id/);
  await expect(context.registry.call('ad_set_status', { ...ad, campaign_id: '10' }, context.ctx)).rejects.toThrow(/ad_group_id/);
  await context.registry.call('ad_set_status', { ...ad, campaign_id: '10', ad_group_id: '20' }, context.ctx);
  expect(microsoft).toHaveBeenLastCalledWith(expect.objectContaining({ tool: 'microsoft_set_ad_status',
    payload: { campaign_id: '10', ad_group_id: '20', ad_id: '30', status: 'Paused' } }), expect.any(Object));
  const change = { provider: 'microsoft', account_id: '1', level: 'ad', id: '30', campaign_id: '10', ad_group_id: '20', status: 'active' };
  await context.registry.call('campaigns_bulk_update', { changes: [change] }, context.ctx);
  expect(microsoft).toHaveBeenLastCalledWith(expect.objectContaining({ payload: expect.objectContaining({ campaign_id: '10', status: 'Active' }) }), expect.any(Object));

  const ebay = vi.spyOn(context.ctx.providers.get('ebay'), 'previewWrite').mockResolvedValue(preview);
  const listing = { provider: 'ebay', account_id: 'EBAY_US', ad_id: '900', status: 'paused' };
  await expect(context.registry.call('ad_set_status', listing, context.ctx)).rejects.toThrow(/campaign_id/);
  await context.registry.call('ad_set_status', { ...listing, campaign_id: '20002' }, context.ctx);
  expect(ebay).toHaveBeenLastCalledWith(expect.objectContaining({ tool: 'ebay_set_ad_status', payload: { campaign_id: '20002', ad_id: '900', status: 'paused' } }), expect.any(Object));

  const linkedin = vi.spyOn(context.ctx.providers.get('linkedin'), 'previewWrite').mockResolvedValue(preview);
  const creative = { provider: 'linkedin', account_id: '1', ad_id: 'urn:li:sponsoredCreative:5' };
  await context.registry.call('ad_set_status', { ...creative, status: 'paused' }, context.ctx);
  expect(linkedin).toHaveBeenLastCalledWith(expect.objectContaining({ tool: 'linkedin_set_creative_status',
    payload: { creative_id: creative.ad_id, status: 'PAUSED' } }), expect.any(Object));
  await expect(context.registry.call('ad_set_status', { ...creative, status: 'active' }, context.ctx)).rejects.toThrow(/linkedin_set_creative_status.*consent/);
  // The native tool stays listed because only it can activate.
  expect(selectRuntimeCatalog(context, { profile: 'full', providers: ['linkedin'] }).registry.list().map(tool => tool.name)).toContain('linkedin_set_creative_status');
});

it('keeps the shared campaign tools the same on every ad platform, apart from what a platform does not have', async () => {
  const { registry } = await runtime();
  const missing = (tool: string) => campaignCases.map(([provider]) => provider).filter(provider => !registry.get(tool).sourceProviders!.includes(provider));
  const levels = { linkedin: 'no ad groups', ebay: 'no ad groups' };
  const exceptions: Record<string, Record<string, string>> = {
    campaigns_list: {}, campaign_set_status: {}, campaign_rename: {},
    campaign_set_budget: { spotify: 'budgets are on ad sets' },
    ad_groups_list: levels, ad_group_rename: levels, ad_group_set_status: levels,
    ad_group_set_budget: { ...levels, apple: 'campaign budget', google: 'campaign budget', gravity: 'campaign budget', microsoft: 'campaign budget', openai: 'campaign budget' },
    ads_list: {},
    ad_set_status: { x: 'a post runs until it is removed' },
  };
  for (const [tool, reasons] of Object.entries(exceptions)) expect(missing(tool), tool).toEqual(Object.keys(reasons).sort());
});

it('changes dates on every ad platform, at the level where the platform keeps them', async () => {
  const names = (await runtime()).registry.list().map(tool => tool.name);
  const level = Object.fromEntries(campaignCases.map(([provider]) => [provider, names.flatMap(name => new RegExp(`^${provider}_set_(.+)_schedule$`).exec(name)?.[1] ?? [])]));
  expect(level).toEqual({
    apple: ['campaign', 'ad_group'], ebay: ['campaign'], google: ['campaign'], gravity: ['campaign'], linkedin: ['campaign'], meta: ['ad_set'], microsoft: ['ad_group'],
    openai: ['campaign'], pinterest: ['campaign'], reddit: ['ad_group'], snapchat: ['campaign'], spotify: ['ad_set'], tiktok: ['ad_group'], x: ['line_item'],
  });
});

it('copies campaigns, ad groups and ads on every ad platform that has them', async () => {
  const context = await runtime(), sources = (name: string) => [...context.registry.get(name).sourceProviders ?? []].sort(), all = campaignCases.map(([provider]) => provider).sort();
  expect(sources('campaign_duplicate')).toEqual(all);
  // LinkedIn has no level between campaign and ad, and ads on eBay are listings.
  expect(sources('ad_group_duplicate')).toEqual(all.filter(provider => !['ebay', 'linkedin'].includes(provider)));
  expect(sources('ad_duplicate')).toEqual(all.filter(provider => provider !== 'ebay'));
  for (const provider of all.filter(item => item !== 'meta')) {
    const { labels } = context.ctx.providers.get(provider).copies!('1234567890');
    expect(Object.keys(labels).sort(), provider).toEqual(['ad', 'ad_group', 'campaign'].filter(level => sources(`${level}_duplicate`).includes(provider)));
  }
});

it.each([
  ['campaign_duplicate', { campaign_id: '100', name: 'Copy', include: 'ad_groups' }, 'meta_duplicate_campaign', { campaign_id: '100', name: 'Copy', include: 'ad_sets' }],
  ['ad_group_duplicate', { ad_group_id: '200', to_campaign_id: '101', end_time: null }, 'meta_duplicate_ad_set', { ad_set_id: '200', campaign_id: '101', include: 'ads', end_time: null }],
  ['ad_duplicate', { ad_id: '300', to_ad_group_id: '201' }, 'meta_duplicate_ad', { ad_id: '300', ad_set_id: '201' }],
])('sends a shared %s on Meta through its own copy tool', async (shared, input, tool, payload) => {
  const context = await runtime(), selected = selectRuntimeCatalog(context, { profile: 'full', providers: ['meta'] });
  const call = vi.spyOn(context.ctx.providers.get('meta'), 'previewWrite').mockResolvedValue(preview);
  await selected.registry.call(shared, { provider: 'meta', account_id: '1234567890', ...input }, selected.ctx);
  expect(call).toHaveBeenLastCalledWith(expect.objectContaining({ tool, accountId: '1234567890', payload }), expect.any(Object));
  expect(selected.registry.list().map(item => item.name)).not.toContain(tool);
});

it('asks for the ad set when a Meta ad is copied into another campaign', async () => {
  const context = await runtime(), call = vi.spyOn(context.ctx.providers.get('meta'), 'previewWrite');
  await expect(context.registry.call('ad_duplicate', { provider: 'meta', account_id: '1234567890', ad_id: '300', to_campaign_id: '999' }, context.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('to_ad_group_id') });
  expect(call).not.toHaveBeenCalled();
});

it('shows who changed what on every ad platform that lets Adport read it', async () => {
  const names = new Set((await runtime()).registry.list().map(tool => tool.name));
  const missing = campaignCases.map(([provider]) => provider).filter(provider => !names.has(`${provider}_change_history`));
  // eBay, Gravity and LinkedIn have no such API. Pinterest and X keep theirs in a closed beta.
  expect(missing.sort()).toEqual(['ebay', 'gravity', 'linkedin', 'pinterest', 'x']);
});

it('sends conversions to every ad platform that takes them', async () => {
  const names = new Set((await runtime()).registry.list().map(tool => tool.name));
  const own: Record<string, string> = { google: 'google_ingest_conversion_events', microsoft: 'microsoft_upload_offline_conversions' };
  const missing = campaignCases.map(([provider]) => provider).filter(provider => !names.has(own[provider] ?? `${provider}_send_conversion_events`));
  // Apple Ads and eBay Promoted Listings count installs and sales themselves and take no events.
  expect(missing.sort()).toEqual(['apple', 'ebay']);
});

it('reads every shared list with the real input schema of each platform, at the default and the largest limit', async () => {
  const context = await runtime();
  const parents: Record<string, object> = { microsoft: { campaign_id: '10', ad_group_id: '20' }, gravity: { ad_group_id: '20' }, x: { ad_group_id: '20' }, ebay: { campaign_id: '10' } };
  const seen: string[] = [];
  const call = context.registry.call.bind(context.registry);
  context.registry.call = async (name, input, ctx) => {
    const tool = context.registry.get(name);
    if (['campaigns_list', 'ad_groups_list', 'ads_list'].includes(name)) return call(name, input, ctx);
    // Strict, because an unknown filter would be dropped without a word.
    expect(tool.input.strict().safeParse(input), `${name} ${JSON.stringify(input)}`).toMatchObject({ success: true });
    seen.push(name);
    return [];
  };
  for (const list of ['campaigns_list', 'ad_groups_list', 'ads_list']) for (const provider of context.registry.get(list).sourceProviders!) for (const limit of [undefined, 500]) {
    const account_id = provider === 'spotify' ? '11111111-1111-4111-8111-111111111111' : provider === 'ebay' ? 'EBAY_US' : '1234567890';
    const before = seen.length;
    await call(list, { provider, account_id, ...(limit ? { limit } : {}),
      ...(list === 'ads_list' ? parents[provider] : list === 'ad_groups_list' && provider === 'microsoft' ? { campaign_id: '10' } : {}) }, context.ctx).catch(() => {});
    expect(seen.length, `${list} ${provider}`).toBe(before + 1);
    if (list === 'campaigns_list') continue;
    const parent = provider === 'spotify' ? account_id : '10';
    await call(list, { provider, account_id, campaign_id: parent, ...(list === 'ads_list' && provider !== 'linkedin' ? { ad_group_id: parent } : {}) }, context.ctx).catch(() => {});
    expect(seen.length, `${list} ${provider} with filters`).toBe(before + 2);
  }
});

it('asks TikTok for the ads of one campaign instead of searching the first page of the account', async () => {
  const context = await runtime(), tiktok = context.ctx.providers.get('tiktok') as AdProvider & { creatives: { ads(input: unknown): Promise<unknown> } };
  const read = vi.spyOn(tiktok.creatives, 'ads').mockResolvedValue({ creatives: [], ads: [], truncated: false });
  await context.registry.call('ads_list', { provider: 'tiktok', account_id: '1', campaign_id: '2', ad_group_id: '3' }, context.ctx);
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ campaign_ids: ['2'], ad_group_ids: ['3'] }));
});

it('lists only the eBay ads of the requested ad group, from the whole campaign', async () => {
  const context = await runtime(), ebay = context.ctx.providers.get('ebay') as AdProvider & { listAds(...input: unknown[]): Promise<unknown> };
  const read = vi.spyOn(ebay, 'listAds').mockResolvedValue({ items: [{ adId: '1', adGroupId: '100' }, { adId: '2', adGroupId: '200' }, { adId: '3', adGroupId: null }], truncated: false });
  const args = { provider: 'ebay', account_id: 'EBAY_US', campaign_id: '55' };
  await expect(context.registry.call('ads_list', args, context.ctx)).resolves.toMatchObject({ ads: [{ id: '1', ad_group_id: '100' }, { id: '2', ad_group_id: '200' }, { id: '3', ad_group_id: null }] });
  await expect(context.registry.call('ads_list', { ...args, ad_group_id: '200', limit: 1 }, context.ctx)).resolves.toMatchObject({ ads: [{ id: '2', ad_group_id: '200' }], truncated: false });
  expect(read.mock.calls).toEqual([['EBAY_US', '55', 101], ['EBAY_US', '55', 5000]]);
});

it('labels a shared budget with the currency of exactly the account it changes', async () => {
  const context = await runtime(), tiktok = context.ctx.providers.get('tiktok') as AdProvider & { accountMetadata(id: string): Promise<object> };
  vi.spyOn(tiktok, 'previewWrite').mockResolvedValue({ ...preview, budgetDeltas: [{ target: 'campaign "A" daily budget', fromMicros: 50_000_000, toMicros: 60_000_000 }] });
  const account = vi.spyOn(tiktok, 'accountMetadata').mockResolvedValue({ currency: 'EUR' }), list = vi.spyOn(tiktok, 'listAccounts');
  await expect(context.registry.call('campaign_set_budget', { provider: 'tiktok', account_id: '101', campaign_id: '2', daily_budget: 60 }, context.ctx)).resolves.toMatchObject({ preview: { budgetDeltas: [{ currency: 'EUR' }] } });
  expect(account).toHaveBeenCalledWith('101');
  expect(list).not.toHaveBeenCalled();
});

it('files the same work under the same category on every platform', async () => {
  const { registry } = await runtime();
  const others = (pattern: RegExp, category: string) => registry.list().filter(tool => pattern.test(tool.name) && !/_api_/.test(tool.name) && (tool.catalog ?? classifyTool(tool.name, tool.namespace)).category !== category).map(tool => tool.name);
  expect(others(/_(?:create|update|delete)_(?:campaign|ad_group|ad_set|adsquad|line_item|ads?)$|_set_(?:bid|budget|(?:ad_group|ad_set|adsquad|line_item)_(?:budget|bidding|schedule|status))$/, 'campaigns')).toEqual([]);
  expect(others(/_(?:create|update|delete)_(?:\w+_)?(?:audience|remarketing_list|lookalike|customer_list)$/, 'audiences')).toEqual([]);
});

it('reads the wrapped OpenAI lists and finds the ads of one campaign through its ad groups', async () => {
  const context = await runtime();
  type Page = { items: object[]; truncated: boolean };
  const openai = context.ctx.providers.get('openai') as AdProvider & { listCampaigns(id: string): Promise<Page>; listAdGroups(id: string, campaign?: string): Promise<Page>; listAds(id: string, group?: string): Promise<Page> };
  vi.spyOn(openai, 'listCampaigns').mockResolvedValue({ items: [{ id: 'c1', name: 'Launch', status: 'paused' }], truncated: true });
  const groups = vi.spyOn(openai, 'listAdGroups').mockResolvedValue({ items: [{ id: 'g1', name: 'A', status: 'active' }, { id: 'g2', name: 'B', status: 'paused' }], truncated: false });
  const ads = vi.spyOn(openai, 'listAds').mockImplementation(async (_account, group) => ({ items: [{ id: `ad-${group ?? 'any'}`, name: 'Ad', status: 'active' }], truncated: false }));
  const args = { provider: 'openai', account_id: 'adacct_1' };
  await expect(context.registry.call('campaigns_list', args, context.ctx)).resolves.toMatchObject({ campaigns: [{ id: 'c1', status: 'paused' }], truncated: true });
  await expect(context.registry.call('ad_groups_list', { ...args, campaign_id: 'c1' }, context.ctx)).resolves.toMatchObject({ ad_groups: [{ id: 'g1', campaign_id: 'c1' }, { id: 'g2' }] });
  await expect(context.registry.call('ads_list', { ...args, campaign_id: 'c1' }, context.ctx)).resolves.toMatchObject({
    ads: [{ id: 'ad-g1', campaign_id: 'c1', ad_group_id: 'g1' }, { id: 'ad-g2', campaign_id: 'c1', ad_group_id: 'g2' }], truncated: false,
  });
  expect(groups).toHaveBeenLastCalledWith('adacct_1', 'c1');
  ads.mockClear();
  // An ad group of another campaign has no ads in this one.
  await expect(context.registry.call('ads_list', { ...args, campaign_id: 'c1', ad_group_id: 'g9' }, context.ctx)).resolves.toMatchObject({ ads: [] });
  expect(ads).not.toHaveBeenCalled();
  // Without a campaign the parent stays unknown instead of being guessed.
  await expect(context.registry.call('ads_list', args, context.ctx)).resolves.toMatchObject({ ads: [{ id: 'ad-any', campaign_id: null, ad_group_id: null }] });
});

it('normalizes ad_groups_list and ads_list across providers with parent validation and GAQL safety', async () => {
  const context = await runtime();
  const google = context.ctx.providers.get('google') as AdProvider & { gaqlSearch(q: unknown): Promise<unknown> };
  const meta = context.ctx.providers.get('meta') as AdProvider & { creatives: { listAdSets(i: unknown): Promise<unknown>; listAds(i: unknown): Promise<unknown> } };
  const x = context.ctx.providers.get('x') as AdProvider & { listLineItems(id: string): Promise<unknown> };

  const googleRead = vi.spyOn(google, 'gaqlSearch')
    .mockResolvedValueOnce({ rows: [{ adGroup: { id: '10', name: 'Core Terms', status: 'ENABLED' }, campaign: { id: '1' } }] })
    .mockResolvedValueOnce({ rows: [{ adGroupAd: { ad: { id: '20', name: 'RSA 1' }, status: 'ENABLED' }, campaign: { id: '1' }, adGroup: { id: '10' } }] });
  vi.spyOn(meta.creatives, 'listAdSets').mockResolvedValue({ rows: [{ id: 'as1', name: 'Prospecting', status: 'ACTIVE', campaign_id: 'c1' }], truncated: false });
  vi.spyOn(meta.creatives, 'listAds').mockResolvedValue({ creatives: [{ id: 'ad1', name: 'Video 1', status: 'ACTIVE', campaign_id: 'c1', ad_group_id: 'as1' }], truncated: false });
  vi.spyOn(x, 'listLineItems').mockResolvedValue([
    { id: 'li1', name: 'Line 1', entity_status: 'ACTIVE', campaign_id: 'cx1' },
    { id: 'li2', name: 'Line 2', entity_status: 'PAUSED', campaign_id: 'cx2' },
  ]);

  await expect(context.registry.call('ad_groups_list', { provider: 'google', account_id: '1234567890', campaign_id: '1' }, context.ctx)).resolves.toEqual({
    provider: 'google', account_id: '1234567890', ad_groups: [{ id: '10', name: 'Core Terms', status: 'ENABLED', campaign_id: '1' }], truncated: false,
  });
  await expect(context.registry.call('ads_list', { provider: 'google', account_id: '1234567890', campaign_id: '1', ad_group_id: '10' }, context.ctx)).resolves.toEqual({
    provider: 'google', account_id: '1234567890', ads: [{ id: '20', name: 'RSA 1', status: 'ENABLED', campaign_id: '1', ad_group_id: '10' }], truncated: false,
  });
  expect(googleRead).toHaveBeenNthCalledWith(1, expect.objectContaining({ resource: 'ad_group', conditions: ['campaign.id = 1'] }));
  expect(googleRead).toHaveBeenNthCalledWith(2, expect.objectContaining({ resource: 'ad_group_ad', conditions: ['campaign.id = 1', 'ad_group.id = 10'] }));
  expect(googleRead).toHaveBeenCalledTimes(2);

  // Reject non-numeric Google filter IDs before GAQL interpolation.
  await expect(context.registry.call('ad_groups_list', { provider: 'google', account_id: '1234567890', campaign_id: '1 OR 1=1' }, context.ctx))
    .rejects.toMatchObject({ code: 'INVALID_INPUT' });

  await expect(context.registry.call('ad_groups_list', { provider: 'meta', account_id: '1234567890' }, context.ctx)).resolves.toMatchObject({
    ad_groups: [{ id: 'as1', name: 'Prospecting', status: 'ACTIVE', campaign_id: 'c1' }],
  });
  await expect(context.registry.call('ads_list', { provider: 'meta', account_id: '1234567890' }, context.ctx)).resolves.toMatchObject({
    ads: [{ id: 'ad1', name: 'Video 1', status: 'ACTIVE', campaign_id: 'c1', ad_group_id: 'as1' }],
  });
  await expect(context.registry.call('ad_groups_list', { provider: 'x', account_id: '18ce54d4x5t', campaign_id: 'cx2' }, context.ctx)).resolves.toEqual({
    provider: 'x', account_id: '18ce54d4x5t', ad_groups: [{ id: 'li2', name: 'Line 2', status: 'PAUSED', campaign_id: 'cx2' }], truncated: false,
  });
  await expect(context.registry.call('ad_groups_list', { provider: 'microsoft', account_id: '1234567890' }, context.ctx))
    .rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('campaign_id') });
  await expect(context.registry.call('ads_list', { provider: 'microsoft', account_id: '1234567890', campaign_id: '1' }, context.ctx))
    .rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('ad_group_id') });
  await expect(context.registry.call('ads_list', { provider: 'gravity', account_id: '1234567890' }, context.ctx))
    .rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('ad_group_id') });
  await expect(context.registry.call('ads_list', { provider: 'ebay', account_id: 'EBAY_US' }, context.ctx))
    .rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('campaign_id') });
});

it('compacts read outputSchemas in compact mode while keeping runtime responses SDK-valid', async () => {
  const context = await runtime();
  const catalog = { profile: 'standard' as const, providers: ['google', 'meta'] as const };
  const fullClient = await connect(createMcpServer({ runtime: context, catalog, compactOutputSchemas: false }));
  const compactClient = await connect(createMcpServer({ runtime: context, catalog, compactOutputSchemas: true }));
  const fullTools = (await fullClient.listTools()).tools;
  const compactTools = (await compactClient.listTools()).tools;
  const fullOutBytes = fullTools.reduce((sum, t) => sum + (t.outputSchema ? Buffer.byteLength(JSON.stringify(t.outputSchema)) : 0), 0);
  const compactOutBytes = compactTools.reduce((sum, t) => sum + (t.outputSchema ? Buffer.byteLength(JSON.stringify(t.outputSchema)) : 0), 0);
  expect(compactOutBytes).toBeLessThan(fullOutBytes * 0.4);
  const meta = context.ctx.providers.get('meta') as AdProvider & { creatives: { listAds(i: unknown): Promise<unknown> } };
  vi.spyOn(meta.creatives, 'listAds').mockResolvedValue({
    ads: [{ id: 'ad1', name: 'Promo' }],
    creatives: [{ id: 'ad1', provider: 'meta', account_id: '123', name: 'Promo', type: 'IMAGE', status: 'ACTIVE', headlines: [], descriptions: [], landing_urls: [], media: [], actions: [] }],
    truncated: false,
  });
  const res = await compactClient.callTool({ name: 'ads_list', arguments: { provider: 'meta', account_id: '123' } });
  expect(res.isError).not.toBe(true);
  expect(res.structuredContent).toMatchObject({ ads: [{ id: 'ad1', name: 'Promo' }] });
  expect(res.structuredContent).not.toHaveProperty('creatives');

  // include_creatives=true returns creative copy, media, and landing URLs from ads_list in Standard.
  const withCreatives = await compactClient.callTool({ name: 'ads_list', arguments: { provider: 'meta', account_id: '123', include_creatives: true } });
  expect(withCreatives.isError).not.toBe(true);
  expect(withCreatives.structuredContent).toMatchObject({
    ads: [{ id: 'ad1', name: 'Promo' }],
    creatives: [{ id: 'ad1', provider: 'meta', account_id: '123', name: 'Promo', type: 'IMAGE' }],
  });

  // Google include_creatives=true delegates to google_ads instead of google_gaql.
  const google = context.ctx.providers.get('google') as AdProvider & { listAds(i: unknown): Promise<unknown> };
  const googleAdsSpy = vi.spyOn(google, 'listAds').mockResolvedValue({
    creatives: [{
      id: '20', provider: 'google', account_id: '1234567890', name: 'RSA 1', type: 'RESPONSIVE_SEARCH_AD',
      status: 'ENABLED', campaign_id: '1', ad_group_id: '10',
      headlines: ['Fast Ads'], descriptions: ['Control your spend'], landing_urls: ['https://adport.dev'],
      media: [], actions: [],
    }],
    truncated: false,
  });
  const googleRes = await compactClient.callTool({
    name: 'ads_list',
    arguments: { provider: 'google', account_id: '1234567890', campaign_id: '1', ad_group_id: '10', include_creatives: true },
  });
  expect(googleRes.isError).not.toBe(true);
  expect(googleAdsSpy).toHaveBeenCalledWith({ account_id: '1234567890', campaign_id: '1', ad_group_id: '10', limit: 100 });
  expect(googleRes.structuredContent).toMatchObject({
    ads: [{ id: '20', name: 'RSA 1', status: 'ENABLED', campaign_id: '1', ad_group_id: '10' }],
    creatives: [{ id: '20', headlines: ['Fast Ads'], landing_urls: ['https://adport.dev'] }],
  });

  // Directory compliance: narrowed shared tools must never name excluded providers, and shared writes stay destructiveHint=true.
  const excludedProviders = /\b(apple|ebay|gravity|linkedin|microsoft|openai|pinterest|reddit|snapchat|spotify|tiktok)\b/i;
  const sharedTools = new Set([
    'campaigns_list', 'campaign_set_status', 'campaign_set_budget',
    'ad_groups_list', 'ad_group_set_status', 'ad_group_set_budget',
    'ads_list', 'ad_set_status',
  ]);
  for (const tool of compactTools) {
    if (sharedTools.has(tool.name)) {
      expect(tool.description, tool.name).not.toMatch(excludedProviders);
      expect(JSON.stringify(tool.inputSchema), tool.name).not.toMatch(excludedProviders);
      if (tool.annotations?.readOnlyHint === false) {
        expect(tool.annotations.destructiveHint, tool.name).toBe(true);
      }
    }
  }
});
