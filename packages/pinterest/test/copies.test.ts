import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { afterEach, describe, expect, it } from 'vitest';
import { PinterestAdsClient, PINTEREST_TOKEN_URL } from '../src/client.js';
import { PinterestAdsProvider } from '../src/provider.js';

// Fields and answers follow Pinterest's OpenAPI 5.32.0, read on 2026-12-26. Answers are simulated.
type Row = Record<string, any>;
const ACCOUNT = '549', BASE = `ad_accounts/${ACCOUNT}`, dirs: string[] = [], STAMPS = { created_time: 1_790_000_000, updated_time: 1_790_000_000, summary_status: 'RUNNING' };
const unix = (iso: string) => Date.parse(iso) / 1000;
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

const campaign = { id: '1', ad_account_id: ACCOUNT, name: 'Autumn', status: 'ACTIVE', type: 'campaign', objective_type: 'CONSIDERATION', is_campaign_budget_optimization: false, is_performance_plus: false, intended_promotion_type: 'CATALOG', daily_spend_cap: null, lifetime_spend_cap: 0, order_line_id: null, tracking_urls: null, start_time: 1_790_000_000, end_time: null, ...STAMPS };
const group = {
  id: '11', ad_account_id: ACCOUNT, campaign_id: '1', name: 'Gardeners', status: 'ACTIVE', type: 'adgroup', billable_event: 'CLICKTHROUGH', bid_strategy_type: 'MAX_BID', bid_in_micro_currency: 1_500_000, budget_in_micro_currency: 20_000_000, budget_type: 'DAILY', pacing_delivery_type: 'STANDARD', placement_group: 'ALL', auto_targeting_enabled: false,
  targeting_spec: { LOCATION: ['US'], GENDER: ['female'], INTEREST: null }, optimization_goal_metadata: { conversion_tag_v3_goal_metadata: null }, lifetime_frequency_cap: 0, targeting_template_ids: null, promotion_id: '0', start_time: 1_790_000_000, end_time: null, conversion_learning_mode_type: 'NOT_ACTIVE', ...STAMPS,
};
const ad = { id: '111', ad_account_id: ACCOUNT, campaign_id: '1', ad_group_id: '11', name: 'Spade', status: 'PAUSED', type: 'ad', pin_id: '9000', creative_type: 'REGULAR', destination_url: 'https://example.com/spade', click_tracking_url: null, grid_click_type: 'CLOSEUP', is_pin_deleted: false, is_removable: false, review_status: 'APPROVED', rejected_reasons: [], ...STAMPS };
const word = (parent: string, value: string, match_type = 'EXACT') => ({ id: `7${value.length}`, parent_id: parent, parent_type: 'ad_group', type: 'keyword', archived: false, bid: null, value, match_type });
const products = { id: '55', ad_group_id: '11', catalog_product_group_id: '66', catalog_product_group_name: 'Tools', creative_type: 'REGULAR', included: true, status: 'ACTIVE', bid_in_micro_currency: null, definition: '*/x', grid_click_type: 'CLOSEUP' };

async function setup({ campaigns = [campaign], groups = [group], ads = [ad], keywords = [], promotions = [], answer }: { campaigns?: Row[]; groups?: Row[]; ads?: Row[]; keywords?: Row[]; promotions?: Row[]; answer?: (path: string, body: any) => Response | undefined } = {}) {
  const writes: Array<{ path: string; body: any }> = [], tables: Record<string, Row[]> = { campaigns, ad_groups: groups, ads };
  const client = new PinterestAdsClient({ clientId: 'client', clientSecret: 'secret', refreshToken: 'refresh' }, async (raw, init = {}) => {
    if (String(raw) === PINTEREST_TOKEN_URL) return Response.json({ access_token: 'access', expires_in: 3600 });
    const url = new URL(String(raw)), path = url.pathname.replace('/v5/', ''), [, , kind, id] = path.split('/') as [string, string, string, string?], query = url.searchParams;
    if (init.method === 'GET') {
      if (id) return Response.json(tables[kind]!.find(row => row.id === id));
      const items = kind === 'keywords' ? keywords.filter(row => row.parent_id === (query.get('campaign_id') ?? query.get('ad_group_id'))) : kind === 'product_group_promotions' ? promotions.filter(row => row.ad_group_id === query.get('ad_group_id'))
        : tables[kind]!.filter(row => query.get('entity_statuses')!.split(',').includes(row.status) && (query.get('campaign_ids') ?? row.campaign_id) === row.campaign_id && (query.get('ad_group_ids') ?? row.ad_group_id) === row.ad_group_id);
      return Response.json({ items, bookmark: null });
    }
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body)); writes.push({ path, body });
    const own = answer?.(path, body); if (own) return own;
    if (kind === 'keywords') return Response.json({ keywords: body.keywords.map((row: Row, index: number) => ({ ...row, id: `8${index}`, parent_id: body.parent_id })), errors: [] });
    if (kind === 'product_group_promotions') return Response.json({ items: body.product_group_promotion.map((row: Row, index: number) => ({ data: { ...row, id: `6${index}`, ad_group_id: body.ad_group_id } })) });
    return Response.json({ items: body.map((row: Row) => ({ data: { ...row, id: String(100 + writes.length), ad_account_id: ACCOUNT }, exceptions: null })) });
  });
  const dir = await mkdtemp(join(tmpdir(), 'adport-copies-')); dirs.push(dir);
  const engine = new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit'))), provider = new PinterestAdsProvider(client);
  const runtime = await createContext({ engine, providerModules: [{ provider, tools: [] }] });
  const preview = (tool: string, input: Row) => runtime.registry.call(tool, { provider: 'pinterest', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>;
  return { writes, preview, async copy(tool: string, input: Row): Promise<Row> { const first = await preview(tool, input); expect(writes).toEqual([]); return { notices: first.preview.review.notices, fields: first.preview.review.fields, ...await preview(tool, { ...input, pending_operation_id: first.pending_operation_id }) }; } };
}

describe('Pinterest copies', () => {
  it('copies a campaign with its keywords, product groups, ad groups and ads', async () => {
    const own = await setup({ groups: [group, { ...group, id: '12', status: 'ARCHIVED' }], keywords: [word('1', 'free', 'BROAD_NEGATIVE'), word('11', 'garden spade'), { ...word('11', 'old'), archived: true }], promotions: [products, { ...products, id: '56', status: 'ARCHIVED' }] });
    const result = await own.copy('campaign_duplicate', { campaign_id: '1', name: 'Autumn 2' });
    expect(own.writes).toEqual([
      { path: `${BASE}/campaigns`, body: [{ name: 'Autumn 2', status: 'PAUSED', objective_type: 'CONSIDERATION', is_campaign_budget_optimization: false, is_performance_plus: false, intended_promotion_type: 'CATALOG' }] },
      { path: `${BASE}/keywords`, body: { parent_id: '101', keywords: [{ match_type: 'BROAD_NEGATIVE', value: 'free' }] } },
      { path: `${BASE}/ad_groups`, body: [{
        name: 'Gardeners', status: 'ACTIVE', campaign_id: '101', billable_event: 'CLICKTHROUGH', bid_strategy_type: 'MAX_BID', bid_in_micro_currency: 1_500_000, budget_in_micro_currency: 20_000_000, budget_type: 'DAILY', pacing_delivery_type: 'STANDARD',
        placement_group: 'ALL', auto_targeting_enabled: false, targeting_spec: { LOCATION: ['US'], GENDER: ['female'] },
      }] },
      { path: `${BASE}/keywords`, body: { parent_id: '103', keywords: [{ match_type: 'EXACT', value: 'garden spade' }] } },
      { path: `${BASE}/product_group_promotions`, body: { ad_group_id: '103', product_group_promotion: [{ catalog_product_group_id: '66', catalog_product_group_name: 'Tools', creative_type: 'REGULAR', included: true, status: 'ACTIVE' }] } },
      { path: `${BASE}/ads`, body: [{ name: 'Spade', status: 'PAUSED', ad_group_id: '103', pin_id: '9000', creative_type: 'REGULAR', destination_url: 'https://example.com/spade', is_removable: false }] },
    ]);
    expect(result.result.resourceIds).toEqual(['101', '103', '106']);
    expect(result.fields).toEqual(expect.arrayContaining([expect.objectContaining({ after: 20_000_000 }), expect.objectContaining({ after: 1_500_000 })]));
    expect(result.notices.join(' ')).not.toContain('does not know');
  });

  it('says what every bid of an ad group is', async () => {
    const own = await setup({ groups: [{ ...group, optimization_goal_metadata: { conversion_tag_v3_goal_metadata: { cpa_goal_value_in_micro_currency: '6000000' } } }], promotions: [{ ...products, bid_in_micro_currency: 300_000 }, { ...products, id: '56', bid_in_micro_currency: 900_000 }] });
    const { preview } = await own.preview('ad_group_duplicate', { ad_group_id: '11', include: 'nothing' });
    expect(preview.review.fields.filter((field: Row) => field.format === 'money').map((field: Row) => [field.label, field.after])).toEqual([['Daily budget', 20_000_000], ['Bid', 1_500_000], ['CPA goal', 6_000_000], ['Highest bid for product groups', 900_000]]);
  });

  it('leaves budget and dates with a campaign that holds the budget', async () => {
    const own = await setup({
      campaigns: [{ ...campaign, objective_type: 'WEB_CONVERSION', intended_promotion_type: 'LEGACY', is_campaign_budget_optimization: true, is_performance_plus: true, daily_spend_cap: 50_000_000 }],
      groups: [{ ...group, bid_strategy_type: 'AUTOMATIC_BID', budget_type: 'CBO_ADGROUP', new_setting: 'x', dca_assets: { titles: ['a'] } }, { ...group, id: '13', name: 'Retargeting', base_ad_group_id: '11' }],
    }), result = await own.copy('campaign_duplicate', { campaign_id: '1', name: 'Plus', include: 'ad_groups', start_time: '2099-01-01T00:00:00Z', end_time: '2099-02-01T00:00:00Z' });
    expect(own.writes).toHaveLength(2);
    expect(own.writes[0]!.body[0]).toMatchObject({ is_campaign_budget_optimization: true, is_performance_plus: true, daily_spend_cap: 50_000_000, start_time: unix('2099-01-01T00:00:00Z'), end_time: unix('2099-02-01T00:00:00Z') });
    for (const key of ['budget_in_micro_currency', 'budget_type', 'bid_in_micro_currency', 'start_time', 'end_time', 'new_setting', 'dca_assets', 'base_ad_group_id']) expect(own.writes[1]!.body[0]).not.toHaveProperty(key);
    expect(result.notices.join(' ')).toMatch(/until 1 February 2027.*dynamic creative assets.*does not copy them: new_setting.*makes further ad groups from "Gardeners"/);
  });

  // Pinterest returned -1 for an ad group without a cap on 2026-12-26.
  it('reads -1 as no frequency cap, asks for no end, and does not promise dates the campaign sets', async () => {
    const own = await setup({ campaigns: [{ ...campaign, is_campaign_budget_optimization: true, daily_spend_cap: 10_000_000 }], groups: [{ ...group, campaign_objective_type: 'CONSIDERATION', lifetime_frequency_cap: -1 }] });
    const result = await own.copy('campaign_duplicate', { campaign_id: '1', name: 'Copy', include: 'ad_groups' });
    expect(own.writes[1]!.body[0]).not.toHaveProperty('lifetime_frequency_cap'); expect(result.notices.join(' ')).not.toContain('does not know');
    await expect(own.preview('ad_group_duplicate', { ad_group_id: '11', end_time: '2099-02-01T00:00:00Z' })).rejects.toThrow('keeps no dates on what is copied here');
    const capped = await setup({ groups: [{ ...group, lifetime_frequency_cap: 3 }] });
    await expect(capped.preview('ad_group_duplicate', { ad_group_id: '11' })).rejects.toThrow('limits how often people see its ads');
  });

  it('copies an ad group with a template, a lifetime budget and new dates to another campaign', async () => {
    const other = { ...campaign, id: '2', name: 'Winter' }, special = { ...group, budget_type: 'LIFETIME', end_time: unix('2026-11-01T00:00:00Z'), targeting_template_ids: ['77'], optimization_goal_metadata: { conversion_tag_v3_goal_metadata: { cpa_goal_value_in_micro_currency: '4000000', conversion_event: 'CHECKOUT', reporting_event: null } } };
    const own = await setup({ campaigns: [campaign, other], groups: [special] });
    await expect(own.preview('ad_group_duplicate', { ad_group_id: '11', to_campaign_id: '2' })).rejects.toThrow('has already ended');
    const result = await own.copy('ad_group_duplicate', { ad_group_id: '11', to_campaign_id: '2', include: 'nothing', start_time: '2099-01-01T00:00:00Z', end_time: '2099-02-01T00:00:00Z' });
    expect(own.writes).toEqual([{ path: `${BASE}/ad_groups`, body: [{
      name: 'Gardeners - Copy', status: 'PAUSED', campaign_id: '2', billable_event: 'CLICKTHROUGH', bid_strategy_type: 'MAX_BID', bid_in_micro_currency: 1_500_000, budget_in_micro_currency: 20_000_000, budget_type: 'LIFETIME', pacing_delivery_type: 'STANDARD', targeting_template_ids: ['77'],
      optimization_goal_metadata: { conversion_tag_v3_goal_metadata: { cpa_goal_value_in_micro_currency: '4000000', conversion_event: 'CHECKOUT' } }, start_time: unix('2099-01-01T00:00:00Z'), end_time: unix('2099-02-01T00:00:00Z'),
    }] }]);
    expect(result.fields).toEqual(expect.arrayContaining([expect.objectContaining({ after: 4_000_000 })]));
    for (const [change, message] of [[{ is_campaign_budget_optimization: true }, 'holds the budget itself'], [{ objective_type: 'AWARENESS' }, 'has the objective AWARENESS'], [{ is_performance_plus: true }, 'uses Performance+'], [{ intended_promotion_type: 'STANDARD_AD' }, 'promotes Pins']] as const)
      await expect((await setup({ campaigns: [campaign, { ...other, ...change }] })).preview('ad_group_duplicate', { ad_group_id: '11', to_campaign_id: '2' })).rejects.toThrow(message);
  });

  it('copies an ad with the same Pin and says what it loses', async () => {
    const own = await setup({ ads: [{ ...ad, status: 'ACTIVE', is_carting: true, carting_products: [{ carting_product_id: 'x' }], is_pin_deleted: true }] }), result = await own.copy('ad_duplicate', { ad_id: '111' });
    expect(own.writes).toEqual([{ path: `${BASE}/ads`, body: [{ name: 'Spade - Copy', status: 'PAUSED', ad_group_id: '11', pin_id: '9000', creative_type: 'REGULAR', destination_url: 'https://example.com/spade', is_removable: false }] }]);
    expect(result.notices.join(' ')).toMatch(/where-to-buy.*was deleted/);
  });

  it('names the new ad group when keywords or product groups are missing, and passes on refusals', async () => {
    const words = Array.from({ length: 101 }, (_, index) => ({ ...word('11', `word ${index}`), id: `9${index}` }));
    const own = await setup({ keywords: words, answer: (path, body) => path.endsWith('/keywords') && body.keywords.length === 1 ? Response.json({ keywords: [], errors: [{ data: {}, error_messages: ['Too many keywords.'] }] }) : undefined });
    await expect(own.copy('ad_group_duplicate', { ad_group_id: '11' })).rejects.toThrow('Pinterest created ad group 101, but only 100 of 101 keywords. Add the rest there or archive it. Too many keywords.');
    const catalog = await setup({ promotions: [products], answer: path => path.endsWith('/product_group_promotions') ? Response.json({ items: [{ exceptions: [{ code: 1, message: 'No catalog.' }] }] }) : undefined });
    await expect(catalog.copy('ad_group_duplicate', { ad_group_id: '11' })).rejects.toThrow('only 0 of 1 product groups. Add the rest there or archive it. No catalog.');
    const refused = await setup({ answer: () => Response.json({ items: [{ data: null, exceptions: [{ code: 2, message: 'Budget too low.' }] }] }) });
    await expect(refused.copy('campaign_duplicate', { campaign_id: '1', name: 'X' })).rejects.toThrow('Pinterest did not create the campaign. Budget too low.');
  });

  it('refuses other accounts, archived sources and what Pinterest does not create', async () => {
    const refuse = async (options: Parameters<typeof setup>[0], message: string, tool = 'campaign_duplicate', input: Row = { campaign_id: '1', name: 'X' }) => { const own = await setup(options); await expect(own.preview(tool, input)).rejects.toThrow(message); expect(own.writes).toEqual([]); };
    await refuse({ campaigns: [{ ...campaign, ad_account_id: '550' }] }, 'account/ID mismatch');
    await refuse({ campaigns: [{ ...campaign, status: 'ARCHIVED' }] }, 'is archived and cannot be copied');
    await refuse({ campaigns: [{ ...campaign, objective_type: 'AWARENESS_RESERVED' }] }, 'no longer creates campaigns with the objective AWARENESS_RESERVED');
    await refuse({ promotions: [{ ...products, catalog_product_group_id: null }] }, 'product groups of the old kind');
    await refuse({ ads: [{ ...ad, status: 'DELETED_DRAFT' }] }, 'is deleted and cannot be copied', 'ad_duplicate', { ad_id: '111' });
    await refuse({ groups: [{ ...group, base_ad_group_id: '10' }] }, 'itself from 10 for Performance+', 'ad_group_duplicate', { ad_group_id: '11' });
  });

  it('refuses names and missing ends in the preview', async () => {
    const refuse = async (options: Parameters<typeof setup>[0], message: string, input: Row = {}) => { const own = await setup(options); await expect(own.preview('campaign_duplicate', { campaign_id: '1', name: 'Autumn 2', ...input })).rejects.toThrow(message); expect(own.writes).toEqual([]); };
    await refuse({ ads: [{ ...ad, name: 'x'.repeat(256) }] }, 'a name of up to 255 characters');
    await refuse({ groups: [{ ...group, name: 'Two\nlines' }] }, 'This ad group name does not fit');
    await refuse({ groups: [{ ...group, budget_type: 'LIFETIME', end_time: unix('2099-02-01T00:00:00Z') }] }, 'ad group "Gardeners" has a lifetime budget and needs an end', { end_time: null });
    await refuse({ campaigns: [{ ...campaign, is_campaign_budget_optimization: true, lifetime_spend_cap: 90_000_000 }] }, 'campaign "Autumn" has a lifetime budget and needs an end');
    await refuse({ groups: [{ ...group, lifetime_frequency_cap: 3 }] }, 'limits how often people see its ads and needs an end');
  });
});
