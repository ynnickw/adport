import { afterEach, describe, expect, it, vi } from 'vitest';
import { CredentialStore } from '@adport/core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { OpenAIAdsClient } from '../src/client.js';
import { OpenAIAdsProvider } from '../src/provider.js';
import { openaiTools } from '../src/tools.js';
import { createOpenAIModule } from '../src/index.js';

// Synthetic fixtures shaped after the official OpenAI Ads API v1 OpenAPI 2.3.0
// schemas and guide examples, reviewed 2026-11-17. See docs/providers/openai.md.
const account = { id: 'adacct_123', name: 'Example', status: 'active', timezone: 'Europe/Paris', currency_code: 'EUR', url: 'https://example.com', preview_url: null, review: { status: 'approved' } };
const campaign = { id: 'cmpn_123', name: 'Launch', status: 'active', description: null, created_at: 1, updated_at: 1, product_feed_id: null, start_time: null, end_time: null, budget: { daily_spend_limit_micros: 50_000_000 }, bidding_type: 'clicks' };
const list = (data: unknown[], hasMore = false, lastId: string | null = null) => ({ object: 'list', data, first_id: null, last_id: lastId, has_more: hasMore });

type Route = { method?: string; path: string; reply: unknown | ((url: URL, init: RequestInit) => unknown); status?: number };
function fixture(routes: Route[]) {
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes.find(r => url.pathname === `/v1/${r.path}` && (r.method ?? 'GET') === init.method);
    if (!route) throw new Error(`Unexpected request ${init.method} ${url.pathname}`);
    const reply = typeof route.reply === 'function' ? (route.reply as (u: URL, i: RequestInit) => unknown)(url, init) : route.reply;
    return Response.json(reply, { status: route.status ?? 200 });
  }) as unknown as typeof fetch;
  const provider = new OpenAIAdsProvider(new OpenAIAdsClient({ apiKey: 'sk-test-secret' }, fetchImpl));
  return { provider, calls };
}
const accountRoute: Route = { path: 'ad_account', reply: account };
const guard = { forcePausedCreation: true };
const dirs: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) await rm(dir, { recursive: true }); });

describe('OpenAI Ads transport and accounts', () => {
  it('lists the key-bound ad account with bearer auth and no redirects', async () => {
    const { provider, calls } = fixture([accountRoute]);
    expect(await provider.listAccounts()).toEqual([{ provider: 'openai', id: 'adacct_123', name: 'Example', currency: 'EUR', timezone: 'Europe/Paris', status: 'active' }]);
    expect(calls[0]!.url.href).toBe('https://api.ads.openai.com/v1/ad_account');
    expect(calls[0]!.init.headers).toMatchObject({ authorization: 'Bearer sk-test-secret' });
    expect(calls[0]!.init.redirect).toBe('error');
  });
  it('redacts the API key from provider errors', async () => {
    const { provider } = fixture([{ path: 'ad_account', status: 401, reply: { error: { message: 'bad key sk-test-secret' } } }]);
    const error = await provider.listAccounts().then(() => new Error("expected failure"), (e: Error) => e);
    expect(error.message).toMatch(/openai: HTTP 401/);
    expect(error.message).not.toContain('sk-test-secret');
  });
  it('rejects another account id than the key account', async () => {
    const { provider } = fixture([accountRoute]);
    await expect(provider.listCampaigns('adacct_other')).rejects.toThrow(/does not match/);
  });
  it('follows after cursors and refuses a repeated cursor', async () => {
    const pages = [list([campaign], true, 'cmpn_123'), list([{ ...campaign, id: 'cmpn_456' }])];
    const { provider, calls } = fixture([accountRoute, { path: 'campaigns', reply: () => pages.shift() }]);
    const result = await provider.listCampaigns('adacct_123');
    expect(result.items.map(c => c.id)).toEqual(['cmpn_123', 'cmpn_456']);
    expect(calls.filter(c => c.url.pathname === '/v1/campaigns')[1]!.url.searchParams.get('after')).toBe('cmpn_123');
    const loop = fixture([accountRoute, { path: 'campaigns', reply: list([campaign], true, 'cmpn_123') }]);
    await expect(loop.provider.listCampaigns('adacct_123')).rejects.toThrow(/pagination/);
  });
  it('rejects malformed responses rather than returning empty success', async () => {
    const { provider } = fixture([accountRoute, { path: 'campaigns', reply: { data: 'nope' } }]);
    await expect(provider.listCampaigns('adacct_123')).rejects.toThrow(/malformed/);
  });
});

describe('OpenAI Ads reporting', () => {
  it('requests account insights for an inclusive date range and normalizes metrics', async () => {
    const { provider, calls } = fixture([accountRoute, { path: 'ad_account/insights', reply: list([
      { id: 'r1', start_time: 1, end_time: 2, campaign_id: 'cmpn_123', campaign_name: 'Launch', campaign_status: 'active', impressions: 1000, clicks: 40, spend: 20, conversions: 4, order_created_attributed_sales: 80 },
      { id: 'r2', start_time: 1, end_time: 2, campaign_id: 'cmpn_456', campaign_name: 'Other', impressions: 0, clicks: 0, spend: 0, conversions: null, order_created_attributed_sales: null },
    ]) }]);
    const report = await provider.report({ level: 'campaign', metrics: ['spend', 'clicks', 'ctr', 'cpc', 'conversions', 'roas'], dateRange: { start: '2026-11-01', end: '2026-11-07' } });
    const params = calls.find(c => c.url.pathname === '/v1/ad_account/insights')!.url.searchParams;
    expect(params.get('aggregation_level')).toBe('campaign');
    expect(params.get('time_granularity')).toBe('none');
    expect(JSON.parse(params.getAll('time_ranges[]')[0]!)).toEqual({ type: 'date_range', since: '2026-11-01', until: '2026-11-07' });
    expect(params.getAll('fields[]')).toEqual(['campaign.id', 'campaign.name', 'campaign.status', 'campaign.impressions', 'campaign.clicks', 'campaign.spend', 'conversions', 'order_created_attributed_sales']);
    expect(params.has('fields')).toBe(false);
    expect(params.has('time_ranges')).toBe(false);
    expect(report.rows[0]).toEqual({ provider: 'openai', accountId: 'adacct_123', currency: 'EUR', entity: { level: 'campaign', id: 'cmpn_123', name: 'Launch', status: 'active' }, metrics: { spend: 20, clicks: 40, ctr: 4, cpc: 0.5, conversions: 4, roas: 4 } });
    expect(report.rows[1]!.metrics).toEqual({ spend: 0, clicks: 0 });
  });
  it('queries each account once even when listed twice', async () => {
    const { provider, calls } = fixture([accountRoute, { path: 'ad_account/insights', reply: list([{ id: 'r', start_time: 1, end_time: 2, impressions: 5 }]) }]);
    const report = await provider.report({ accountIds: ['adacct_123', 'adacct_123'], level: 'account', metrics: ['impressions'], dateRange: { start: '2026-11-01', end: '2026-11-01' } });
    expect(report.rows).toHaveLength(1);
    expect(calls.filter(c => c.url.pathname === '/v1/ad_account/insights')).toHaveLength(1);
  });
  it('maps account level to ad_account rows', async () => {
    const { provider, calls } = fixture([accountRoute, { path: 'ad_account/insights', reply: list([{ id: 'r', start_time: 1, end_time: 2, impressions: 5, spend: 1 }]) }]);
    const report = await provider.report({ level: 'account', metrics: ['impressions'], dateRange: { start: '2026-11-01', end: '2026-11-01' } });
    expect(calls.at(-1)!.url.searchParams.get('aggregation_level')).toBe('ad_account');
    expect(calls.at(-1)!.url.searchParams.getAll('fields[]').slice(0, 3)).toEqual(['ad_account.id', 'ad_account.name', 'ad_account.impressions']);
    expect(report.rows[0]!.entity).toEqual({ level: 'account', id: 'adacct_123', name: 'Example', status: 'active' });
  });
});

describe('OpenAI Ads guarded writes', () => {
  it('forces paused creation, sends an idempotency key and checks the receipt', async () => {
    const { provider, calls } = fixture([accountRoute, { method: 'POST', path: 'campaigns', reply: (_url: URL, init: RequestInit) => ({ ...campaign, id: 'cmpn_new', ...JSON.parse(String(init.body)) }) }]);
    const op = { provider: 'openai', accountId: 'adacct_123', tool: 'openai_create_campaign', kind: 'create' as const, payload: { name: 'New', status: 'active', lifetime_spend_limit_micros: 10_000_000, target_location_ids: ['1000001'], start_time: '2026-12-01T00:00:00Z' } };
    const preview = await provider.previewWrite(op, guard);
    expect(preview.coercions).toEqual(['status coerced to paused by policy (paused_creation)']);
    expect(preview.budgetDeltas).toEqual([{ target: 'new campaign lifetime_spend_limit_micros', toMicros: 10_000_000 }]);
    expect(calls.some(c => c.init.method === 'POST')).toBe(false);
    expect(await provider.applyWrite(op, guard)).toEqual({ applied: true, resourceIds: ['cmpn_new'] });
    const post = calls.find(c => c.init.method === 'POST')!;
    expect(JSON.parse(String(post.init.body))).toEqual({ name: 'New', status: 'paused', budget: { lifetime_spend_limit_micros: 10_000_000 }, start_time: 1796083200, targeting: { locations: { include: [{ id: '1000001' }] } } });
    expect((post.init.headers as Record<string, string>)['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  });
  it('requires a spend limit on creation', async () => {
    const { provider } = fixture([accountRoute]);
    await expect(provider.previewWrite({ provider: 'openai', accountId: 'adacct_123', tool: 'openai_create_campaign', kind: 'create', payload: { name: 'New' } }, guard)).rejects.toThrow();
  });
  it.each(['description', 'bidding_type', 'objective', 'billing_event_type', 'start_time', 'end_time', 'targeting', 'conversion_event_setting_ids'])(
    'rejects a creation receipt that drops the requested %s', async field => {
      const { provider } = fixture([accountRoute, { method: 'POST', path: 'campaigns', reply: (_url: URL, init: RequestInit) => {
        const body = JSON.parse(String(init.body)); delete body[field];
        return { id: 'cmpn_new', ...body };
      } }]);
      await expect(provider.applyWrite({ provider: 'openai', accountId: 'adacct_123', tool: 'openai_create_campaign', kind: 'create', payload: {
        name: 'Conversion launch', lifetime_spend_limit_micros: 10_000_000, description: 'Approved description', bidding_type: 'conversions', objective: 'conversions', billing_event_type: 'click',
        conversion_event_setting_ids: ['ces_123'], start_time: '2026-12-01T00:00:00Z', end_time: '2026-12-08T00:00:00Z', target_location_ids: ['1000001'],
      } }, guard)).rejects.toThrow(/receipt mismatch/);
    });
  it('rejects blank names, unsupported fields and conversion bidding without a goal', async () => {
    const { provider } = fixture([accountRoute]);
    for (const payload of [
      { name: '   ', daily_spend_limit_micros: 10_000_000 },
      { name: 'New', lifetime_spend_limit_micros: 10_000_000, target_countris: ['US'] },
      { name: 'New', lifetime_spend_limit_micros: 10_000_000, bidding_type: 'conversions' },
    ]) await expect(provider.previewWrite({ provider: 'openai', accountId: 'adacct_123', tool: 'openai_create_campaign', kind: 'create', payload }, guard)).rejects.toThrow();
  });
  it('preserves OpenAPI-supported daily-only caps, objectives and country targeting', async () => {
    const { provider, calls } = fixture([accountRoute, { method: 'POST', path: 'campaigns', reply: (_url: URL, init: RequestInit) => ({ id: 'cmpn_new', ...JSON.parse(String(init.body)) }) }]);
    await provider.applyWrite({ provider: 'openai', accountId: 'adacct_123', tool: 'openai_create_campaign', kind: 'create', payload: {
      name: 'Daily launch', daily_spend_limit_micros: 10_000_000, objective: 'clicks', billing_event_type: 'click', target_countries: ['US'],
    } }, guard);
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toMatchObject({ budget: { daily_spend_limit_micros: 10_000_000 }, objective: 'clicks', billing_event_type: 'click', targeting: { locations: { countries: ['US'] } } });
  });
  it.each([{ objective: 'clicks' }, { billing_event_type: 'click' }])('rejects an incomplete objective/billing pair before sending a write (%j)', async fields => {
    const { provider, calls } = fixture([accountRoute]);
    await expect(provider.previewWrite({ provider: 'openai', accountId: account.id, tool: 'openai_create_campaign', kind: 'create', payload: {
      name: 'Incomplete billing', daily_spend_limit_micros: 1_000_000, ...fields,
    } }, guard)).rejects.toThrow(/objective and billing_event_type together/);
    expect(calls.some(call => call.init.method === 'POST')).toBe(false);
  });
  it('accepts country targeting expanded into native country records alongside explicit location IDs', async () => {
    const { provider } = fixture([accountRoute, { method: 'POST', path: 'campaigns', reply: (_url: URL, init: RequestInit) => ({
      id: 'cmpn_new', ...JSON.parse(String(init.body)), targeting: { locations: { include: [
        { id: '2000043', type: 'region', country_code: 'US' },
        { id: '1000056', type: 'country', country_code: 'DE', name: 'Germany' },
      ] } },
    }) }]);
    expect(await provider.applyWrite({ provider: 'openai', accountId: account.id, tool: 'openai_create_campaign', kind: 'create', payload: {
      name: 'Country launch', daily_spend_limit_micros: 15_000_000, bidding_type: 'clicks', target_countries: ['DE'], target_location_ids: ['2000043'],
    } }, guard)).toEqual({ applied: true, resourceIds: ['cmpn_new'] });
  });
  it.each([
    { include: [] },
    { include: [{ id: '1000001', type: 'country', country_code: 'US' }] },
    { include: [{ id: '2000001', type: 'region', country_code: 'DE' }] },
    { include: [{ id: '1000056', type: 'country', country_code: 'DE' }, { id: '1000001', type: 'country', country_code: 'US' }] },
    { include: [{ id: '1000056', type: 'country', country_code: 'DE' }, { id: '1000056', type: 'country', country_code: 'DE' }] },
  ])('rejects expanded targeting that changes the approved country (%j)', async ({ include }) => {
    const { provider } = fixture([accountRoute, { method: 'POST', path: 'campaigns', reply: (_url: URL, init: RequestInit) => ({
      id: 'cmpn_new', ...JSON.parse(String(init.body)), targeting: { locations: { include } },
    }) }]);
    await expect(provider.applyWrite({ provider: 'openai', accountId: account.id, tool: 'openai_create_campaign', kind: 'create', payload: {
      name: 'Country launch', daily_spend_limit_micros: 15_000_000, target_countries: ['DE'],
    } }, guard)).rejects.toThrow(/receipt mismatch/);
  });
  it('rejects creation with both budget types before sending a write', async () => {
    const { provider, calls } = fixture([accountRoute]);
    await expect(provider.previewWrite({ provider: 'openai', accountId: account.id, tool: 'openai_create_campaign', kind: 'create', payload: {
      name: 'Two budgets', daily_spend_limit_micros: 10_000_000, lifetime_spend_limit_micros: 100_000_000,
    } }, guard)).rejects.toThrow(/exactly one/);
    expect(calls.some(call => call.init.method === 'POST')).toBe(false);
  });
  it('rejects a creation receipt that adds an unapproved budget type', async () => {
    const { provider } = fixture([accountRoute, { method: 'POST', path: 'campaigns', reply: (_url: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      return { id: 'cmpn_new', ...body, budget: { ...body.budget, lifetime_spend_limit_micros: 100_000_000 } };
    } }]);
    await expect(provider.applyWrite({ provider: 'openai', accountId: account.id, tool: 'openai_create_campaign', kind: 'create', payload: {
      name: 'Daily launch', daily_spend_limit_micros: 15_000_000,
    } }, guard)).rejects.toThrow(/receipt mismatch/);
  });
  it.each([{}, { daily_spend_limit_micros: 1_000_000 }, { daily_spend_limit_micros: 70_000_000, lifetime_spend_limit_micros: 100_000_000 }])(
    'rejects a receipt with a missing, changed or additional budget limit (%j)', async budget => {
      const { provider } = fixture([accountRoute, { path: 'campaigns/cmpn_123', reply: campaign },
        { method: 'POST', path: 'campaigns/cmpn_123', reply: { ...campaign, budget } }]);
      await expect(provider.applyWrite({ provider: 'openai', accountId: account.id, tool: 'openai_set_budget', kind: 'update', payload: { campaign_id: campaign.id, budget_micros: 70_000_000 } }, guard)).rejects.toThrow(/budget receipt mismatch/);
    });
  it.each([
    { budget: { lifetime_spend_limit_micros: 500_000_000 }, field: 'daily_spend_limit_micros' },
    { budget: { daily_spend_limit_micros: 50_000_000 }, field: 'lifetime_spend_limit_micros' },
    { budget: { daily_spend_limit_micros: 50_000_000, lifetime_spend_limit_micros: 500_000_000 }, field: 'daily_spend_limit_micros' },
  ])('refuses budget-type replacement and ambiguous native caps before a write (%j)', async ({ budget, field }) => {
    const { provider, calls } = fixture([accountRoute, { path: 'campaigns/cmpn_123', reply: { ...campaign, budget } }]);
    await expect(provider.previewWrite({ provider: 'openai', accountId: account.id, tool: 'openai_set_budget', kind: 'update', payload: { campaign_id: campaign.id, field, budget_micros: 70_000_000 } }, guard)).rejects.toThrow(/mutually exclusive/);
    expect(calls.some(call => call.init.method === 'POST')).toBe(false);
  });
  it.each(['daily_spend_limit_micros', 'lifetime_spend_limit_micros'])('updates the existing %s and reports its policy delta', async field => {
    const { provider, calls } = fixture([accountRoute, { path: 'campaigns/cmpn_123', reply: { ...campaign, budget: { [field]: 50_000_000 } } },
      { method: 'POST', path: 'campaigns/cmpn_123', reply: (_u: URL, init: RequestInit) => ({ ...campaign, ...JSON.parse(String(init.body)) }) }]);
    const op = { provider: 'openai', accountId: account.id, tool: 'openai_set_budget', kind: 'update' as const, payload: { campaign_id: campaign.id, field, budget_micros: 70_000_000 } };
    expect((await provider.previewWrite(op, guard)).budgetDeltas).toEqual([{ target: `campaign cmpn_123 ${field}`, fromMicros: 50_000_000, toMicros: 70_000_000 }]);
    await provider.applyWrite(op, guard);
    expect(JSON.parse(String(calls.find(call => call.init.method === 'POST')!.init.body))).toEqual({ budget: { [field]: 70_000_000 } });
  });
  it.each([
    ['openai_set_campaign_status', 'campaigns', { campaign_id: 'cmpn_123' }],
    ['openai_set_ad_group_status', 'ad_groups', { ad_group_id: 'cmpn_123' }],
    ['openai_set_ad_status', 'ads', { ad_id: 'cmpn_123' }],
  ])('%s uses the pause action and verifies the receipt', async (tool, resource, ids) => {
    const { provider, calls } = fixture([accountRoute, { path: `${resource}/cmpn_123`, reply: campaign }, { method: 'POST', path: `${resource}/cmpn_123/pause`, reply: { ...campaign, status: 'paused' } }]);
    const op = { provider: 'openai', accountId: 'adacct_123', tool, kind: 'update' as const, payload: { ...ids, status: 'paused' } };
    expect((await provider.previewWrite(op, guard)).changes).toEqual(['~ cmpn_123 status: active → paused']);
    expect(await provider.applyWrite(op, guard)).toEqual({ applied: true, resourceIds: ['cmpn_123'] });
    expect(calls.at(-1)!.url.pathname).toBe(`/v1/${resource}/cmpn_123/pause`);
  });
  it('fails loudly on a status receipt mismatch', async () => {
    const { provider } = fixture([accountRoute, { path: 'campaigns/cmpn_123', reply: campaign }, { method: 'POST', path: 'campaigns/cmpn_123/pause', reply: campaign }]);
    await expect(provider.applyWrite({ provider: 'openai', accountId: 'adacct_123', tool: 'openai_set_campaign_status', kind: 'update', payload: { campaign_id: 'cmpn_123', status: 'paused' } }, guard)).rejects.toThrow(/receipt mismatch/);
  });
  it('rejects unknown write tools', async () => {
    const { provider } = fixture([accountRoute]);
    await expect(provider.previewWrite({ provider: 'openai', accountId: 'adacct_123', tool: 'openai_delete_everything', kind: 'remove', payload: {} }, guard)).rejects.toThrow(/unsupported/);
  });
});

describe('OpenAI Ads module', () => {
  it('registers guarded write tools with pending operation ids', () => {
    const { provider } = fixture([]);
    const tools = openaiTools(provider);
    expect(tools.map(t => t.name)).toEqual(['openai_conversion_sources', 'openai_conversion_event_settings', 'openai_conversion_events', 'openai_conversion_insights', 'openai_list_campaigns', 'openai_ad_groups', 'openai_ads', 'openai_create_campaign', 'openai_set_campaign_status', 'openai_set_campaign_schedule', 'openai_set_ad_group_status', 'openai_set_ad_status', 'openai_archive_entity', 'openai_set_budget']);
    for (const tool of tools.filter(t => !t.annotations.readOnly)) expect(tool.input.shape.pending_operation_id).toBeDefined();
  });
  it('loads from stored credentials or OPENAI_ADS_API_KEY', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'adport-openai-')); dirs.push(home);
    vi.stubEnv('ADPORT_HOME', home);
    vi.stubEnv('OPENAI_ADS_API_KEY', '');
    expect(await createOpenAIModule(new CredentialStore())).toBeUndefined();
    vi.stubEnv('OPENAI_ADS_API_KEY', 'sk-env');
    expect((await createOpenAIModule(new CredentialStore()))?.provider.id).toBe('openai');
  });
});

describe('OpenAI Ads conversion reads', () => {
  const tool = (provider: OpenAIAdsProvider, name: string) => openaiTools(provider).find(t => t.name === name)! as unknown as { input: { safeParse: (value: unknown) => { success: boolean } }; handler: (input: unknown, ctx: never) => Promise<unknown> };
  const ctx = {} as never;
  it('lists received events without their payloads', async () => {
    const { provider, calls } = fixture([accountRoute, { path: 'conversions/events', reply: { object: 'list', data: [
      { data_source_id: 'src_1', event_type: 'registration_completed', custom_event_name: null, action_source: 'website', event_timestamp_ms: 1795996800000, received_at_ms: 1795996860000, api_channel: 'conversions_api', event_data_json: '{"user":{"email":"hashed"}}', user_data: { email: 'private' } },
    ] } }]);
    const result = await tool(provider, 'openai_conversion_events').handler({ account_id: 'adacct_123', pixel_id: 'px_1', limit: 50 }, ctx) as { events: Array<Record<string, unknown>> };
    expect(calls.at(-1)!.url.search).toBe('?pid=px_1&limit=50');
    expect(result.events[0]).toMatchObject({ event_type: 'registration_completed', api_channel: 'conversions_api', received_at: '2026-11-30T00:01:00.000Z' });
    expect(result.events[0]).not.toHaveProperty('event_data_json');
    expect(result.events[0]).not.toHaveProperty('user_data');
  });
  it('posts account-level conversion insights for an inclusive date range', async () => {
    const { provider, calls } = fixture([accountRoute, { method: 'POST', path: 'conversions/insights', reply: { object: 'list', count: 1, account_currency: 'USD', data: [{ entity_id: 'adacct_123', conversions: 12, click_through_conversions: 10, view_through_conversions: 2, order_created_attributed_sales: '120.5', order_created_attributed_sales_currency: 'USD' }] } }]);
    const result = await tool(provider, 'openai_conversion_insights').handler({ account_id: 'adacct_123', since: '2026-11-01', until: '2026-11-07', aggregation_level: 'campaign', time_granularity: 'none', include_events: false }, ctx) as { data: Array<{ conversions: number }> };
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ aggregation_level: 'campaign', time_granularity: 'none', time_ranges: ['{"type":"date_range","since":"2026-11-01","until":"2026-11-07"}'], group_by_entity: false });
    expect(result.data[0]!.conversions).toBe(12);
  });
  it('rejects event names without the event expansion and checks the account first', async () => {
    const { provider } = fixture([accountRoute]);
    expect(tool(provider, 'openai_conversion_insights').input.safeParse({ account_id: 'adacct_123', since: '2026-11-01', until: '2026-11-07', event_names: ['Signup'] }).success).toBe(false);
    await expect(tool(provider, 'openai_conversion_sources').handler({ account_id: 'adacct_other' }, ctx)).rejects.toThrow(/does not match/);
  });
});

// Update Campaign contract, applied to a paused live campaign 2026-12-23: null clears end_time.
describe('OpenAI Ads campaign dates', () => {
  const op = (payload: Record<string, unknown>) => ({ provider: 'openai', accountId: account.id, tool: 'openai_set_campaign_schedule', kind: 'update' as const, payload: { campaign_id: campaign.id, ...payload } });
  const dated = { ...campaign, start_time: 1577836800, end_time: 1580428800 };
  const update = (reply: unknown): Route[] => [accountRoute, { path: 'campaigns/cmpn_123', reply: dated }, { method: 'POST', path: 'campaigns/cmpn_123', reply }];
  it('sends Unix seconds, leaves omitted dates out and warns about restarted spend', async () => {
    const { provider, calls } = fixture(update({ ...dated, end_time: 4073673600 }));
    const preview = await provider.previewWrite(op({ end_time: '2099-02-02T01:00:00+01:00' }), guard);
    expect(preview.changes[0]).toBe('~ campaign cmpn_123 end_time 2020-01-31T00:00:00.000Z → 2099-02-02T01:00:00+01:00');
    expect(preview.changes[1]).toMatch(/^! The campaign has ended/);
    await provider.applyWrite(op({ end_time: '2099-02-02T01:00:00+01:00' }), guard);
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ end_time: 4073673600 });
  });
  it('clears the end date with null and rejects a receipt that kept it', async () => {
    const cleared = fixture(update({ ...dated, end_time: null }));
    await expect(cleared.provider.applyWrite(op({ end_time: null }), guard)).resolves.toMatchObject({ applied: true });
    expect(JSON.parse(String(cleared.calls.at(-1)!.init.body))).toEqual({ end_time: null });
    await expect(fixture(update(dated)).provider.applyWrite(op({ end_time: null }), guard)).rejects.toThrow('schedule receipt mismatch');
  });
});

// POST /{campaigns,ad_groups,ads}/{id}/archive, OpenAPI 2.3.0 read 2026-12-23: no body, irreversible, status "archived".
describe('OpenAI Ads archiving', () => {
  const op = (entity: string) => ({ provider: 'openai', accountId: account.id, tool: 'openai_archive_entity', kind: 'remove' as const, payload: { entity, resource_id: 'item_1' } });
  const item = { ...campaign, id: 'item_1', status: 'paused' };
  it.each([['campaign', 'campaigns'], ['ad_group', 'ad_groups'], ['ad', 'ads']])('previews and archives one %s', async (entity, path) => {
    const { provider, calls } = fixture([accountRoute, { path: `${path}/item_1`, reply: item }, { method: 'POST', path: `${path}/item_1/archive`, reply: { ...item, status: 'archived' } }]);
    const preview = await provider.previewWrite(op(entity), guard);
    expect(preview.changes).toEqual([`- ${entity.replace('_', ' ')} item_1 "Launch" (paused → archived)`]);
    expect(calls.every(call => call.init.method === 'GET')).toBe(true);
    expect(await provider.applyWrite(op(entity), guard)).toEqual({ applied: true, resourceIds: ['item_1'] });
    expect(calls.at(-1)!.init.body).toBeUndefined();
  });
  it('refuses archived items and unconfirmed receipts', async () => {
    await expect(fixture([accountRoute, { path: 'ads/item_1', reply: { ...item, status: 'archived' } }]).provider.previewWrite(op('ad'), guard)).rejects.toThrow('already archived');
    await expect(fixture([accountRoute, { path: 'ads/item_1', reply: item }, { method: 'POST', path: 'ads/item_1/archive', reply: item }]).provider.applyWrite(op('ad'), guard)).rejects.toThrow('was not confirmed');
  });
});
