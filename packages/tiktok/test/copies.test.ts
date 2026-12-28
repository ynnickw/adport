import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TikTokClient } from '../src/client.js';
import { TikTokAdsProvider } from '../src/provider.js';

// Shapes follow the get and create pages of the v1.3 reference, read on 2026-12-26. Answers are simulated.
type Row = Record<string, any>;
const ACCOUNT = '7000000000000000001', dirs: string[] = [], stamps = { advertiser_id: ACCOUNT, create_time: '2026-11-01 10:00:00', modify_time: '2026-11-01 10:00:00' };
const campaign: Row = {
  ...stamps, campaign_id: 'c1', campaign_name: 'Spring', campaign_automation_type: 'MANUAL', is_smart_performance_campaign: false, objective_type: 'TRAFFIC', objective: 'LANDING_PAGE', campaign_type: 'REGULAR_CAMPAIGN', app_promotion_type: 'UNSET', is_search_campaign: false,
  budget_mode: 'BUDGET_MODE_TOTAL', budget: 500.5, budget_optimize_on: false, special_industries: ['CREDIT'], rta_id: null, app_id: null, roas_bid: 0, bid_type: null, operation_status: 'ENABLE', secondary_status: 'CAMPAIGN_STATUS_ENABLE', is_new_structure: true, po_number: 'PO-7',
};
const group: Row = {
  ...stamps, adgroup_id: 'g1', adgroup_name: 'Readers', campaign_id: 'c1', campaign_name: 'Spring', promotion_type: 'WEBSITE', placement_type: 'PLACEMENT_TYPE_NORMAL', placements: ['PLACEMENT_TIKTOK'], location_ids: ['2921044'], languages: [], gender: 'GENDER_UNLIMITED', age_groups: null,
  audience_ids: ['88'], excluded_audience_ids: [], operating_systems: ['ANDROID'], budget_mode: 'BUDGET_MODE_DAY', budget: 20.25, scheduled_budget: 0, schedule_type: 'SCHEDULE_FROM_NOW', schedule_start_time: '2026-11-01 00:00:00', schedule_end_time: '2036-11-01 00:00:00', dayparting: '1'.repeat(336),
  optimization_goal: 'CLICK', bid_type: 'BID_TYPE_CUSTOM', bid_price: 0.35, conversion_bid_price: 0, deep_cpa_bid: 0, roas_bid: 0, billing_event: 'CPC', pacing: 'PACING_MODE_SMOOTH', search_result_enabled: false, comment_disabled: false, video_download_disabled: true, share_disabled: false, category_id: '0',
  brand_safety_type: 'NO_BRAND_SAFETY', bid_display_mode: 'CPMV', ios14_quota_type: 'UNOCCUPIED', creative_material_mode: 'CUSTOM', auto_targeting_enabled: false, targeting_expansion: { expansion_enabled: false, expansion_types: [] }, statistic_type: null, operation_status: 'ENABLE',
  secondary_status: 'ADGROUP_STATUS_DELIVERY_OK', is_new_structure: true, skip_learning_phase: false, inventory_filter_enabled: false, is_hfss: false,
};
const ad: Row = {
  ...stamps, ad_id: 'a1', ad_name: 'Video', adgroup_id: 'g1', campaign_id: 'c1', campaign_automation_type: 'MANUAL', ad_format: 'SINGLE_VIDEO', identity_type: 'CUSTOMIZED_USER', identity_id: '55', video_id: 'v1', image_ids: ['i1'], ad_text: 'Read more', ad_texts: null, call_to_action: 'LEARN_MORE', call_to_action_id: null,
  landing_page_url: 'https://example.com/?a=1', utm_params: [{ field: 'utm_source', value: 'tiktok' }], page_id: null, deeplink: '', deeplink_type: 'NORMAL', deeplink_format_type: 'NONE', shopping_ads_fallback_type: 'DEFAULT', creative_auto_enhancement_strategy_list: [], tracking_pixel_id: 0, promotional_music_disabled: false,
  optimization_event: null, share_disabled: false, is_aco: false, operation_status: 'DISABLE', secondary_status: 'AD_STATUS_DISABLE', profile_image_url: 'https://p.example/x.jpg', creative_authorized: false,
};
const smartCampaign: Row = {
  ...stamps, campaign_id: 'c1', campaign_name: 'Sales', objective_type: 'WEB_CONVERSIONS', sales_destination: 'WEBSITE', campaign_type: 'REGULAR_CAMPAIGN', budget_optimize_on: true, budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET', budget: 50, current_budget: 60, budget_auto_adjust_strategy: 'SCALE_BUDGET',
  scale_budget_setting: { increase_budget: 25, target_cpa: 8 }, catalog_enabled: false, operation_status: 'ENABLE', secondary_status: 'CAMPAIGN_STATUS_ENABLE', smart_plus_adgroup_mode: 'MULTIPLE', is_promotional_campaign: false,
};
const smartGroup: Row = {
  ...stamps, adgroup_id: 'g1', adgroup_name: 'Buyers', campaign_id: 'c1', campaign_name: 'Sales', promotion_type: 'WEBSITE', promotion_website_type: 'UNSET', optimization_goal: 'CONVERT', optimization_event: 'SHOPPING', pixel_id: '99', bid_type: 'BID_TYPE_CUSTOM', bid_price: 0, conversion_bid_price: 7.5, billing_event: 'OCPM',
  budget_mode: 'BUDGET_MODE_INFINITE', budget: 0, schedule_type: 'SCHEDULE_FROM_NOW', schedule_start_time: '2027-02-01 08:00:00', schedule_end_time: '2037-02-01 08:00:00', placement_type: ['PLACEMENT_TYPE_AUTOMATIC'], placements: ['PLACEMENT_TIKTOK'], pacing: 'PACING_MODE_SMOOTH', search_result_enabled: true, skip_learning_phase: true,
  targeting_optimization_mode: 'AUTOMATIC', suggestion_audience_enabled: false, targeting_spec: { location_ids: ['6252001'], age_groups: ['AGE_18_24'], spc_audience_age: 'OVER_EIGHTEEN', spending_power: 'ALL', brand_safety_type: 'EXPANDED_INVENTORY' }, operation_status: 'ENABLE', secondary_status: 'ADGROUP_STATUS_DELIVERY_OK',
};
const smartAd: Row = {
  ...stamps, smart_plus_ad_id: 'a1', ad_name: 'Post', adgroup_id: 'g1', campaign_id: 'c1', operation_status: 'ENABLE', secondary_status: 'AD_STATUS_DELIVERY_OK', landing_page_url_list: [{ landing_page_url: 'https://example.com/' }], page_list: [],
  creative_list: [
    { ad_material_id: 'm1', smart_plus_creative_id: 's1', material_operation_status: 'ENABLE', creative_info: { ad_format: 'SINGLE_VIDEO', tiktok_item_id: '777', identity_type: 'TT_USER', identity_id: 'tt1', video_info: null } },
    { ad_material_id: 'm2', smart_plus_creative_id: 's2', material_operation_status: 'DISABLE', creative_info: { ad_format: 'SINGLE_VIDEO', tiktok_item_id: '778', identity_type: 'TT_USER', identity_id: 'tt1' } },
  ],
  ad_configuration: { call_to_action_id: '4242', creative_auto_enhancement_strategy_list: [], product_info_enabled: 'UNSET', tracking_info: { tracking_pixel_id: '99', click_tracking_url: '' } },
};
const smart = (row: Row, change: Row = {}): Row => ({ advertiser_id: ACCOUNT, campaign_automation_type: 'UPGRADED_SMART_PLUS', campaign_id: row.campaign_id, adgroup_id: row.adgroup_id, ...(row.smart_plus_ad_id ? { ad_id: 's1', smart_plus_ad_id: row.smart_plus_ad_id } : {}), operation_status: 'ENABLE', ...change });
const SMART = { 'campaign/get': [smart(smartCampaign)], 'adgroup/get': [smart(smartGroup)], 'ad/get': [smart(smartAd)], 'smart_plus/campaign/get': [smartCampaign], 'smart_plus/adgroup/get': [smartGroup], 'smart_plus/ad/get': [smartAd] };

async function setup(change: Record<string, Row[]> = {}, failOn?: string, rawAd?: string) {
  const data: Record<string, Row[]> = { 'campaign/get': [campaign], 'adgroup/get': [group], 'ad/get': [ad], ...change }, writes: Array<{ path: string; body: Row }> = []; let next = 0;
  const client = new TikTokClient({ accessToken: 'inert' }, async (raw, init: RequestInit = {}) => {
    const url = new URL(String(raw)), path = url.pathname.replace('/open_api/v1.3/', '').replace(/\/$/, ''), answer = (value: unknown) => Response.json({ code: 0, message: 'OK', data: value });
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body)); writes.push({ path, body });
      if (path === failOn) return Response.json({ code: 40002, message: 'Not accepted' });
      const id = `n${++next}`;
      return answer(path === 'ad/create' ? { ad_ids: [id], creatives: [] } : path === 'smart_plus/ad/create' ? { smart_plus_ad_id: id } : path.endsWith('campaign/create') ? { campaign_id: id } : { adgroup_id: id });
    }
    if (path === 'advertiser/info') return answer({ list: [{ advertiser_id: ACCOUNT, currency: 'EUR' }] });
    if (path === 'identity/info') return answer({ identity_info: { display_name: 'Shop', available_status: 'AVAILABLE', can_push_video: true } });
    const filtering = JSON.parse(url.searchParams.get('filtering') ?? '{}') as Record<string, string[]>, keys: Record<string, string> = { campaign_ids: 'campaign_id', adgroup_ids: 'adgroup_id', ad_ids_v2: 'ad_id', smart_plus_ad_ids: 'smart_plus_ad_id' };
    expect(url.searchParams.get('advertiser_id')).toBe(ACCOUNT);
    if (path === 'ad/get' && rawAd) return new Response(rawAd, { status: 200 });
    const list = (data[path] ?? []).filter(row => Object.entries(filtering).every(([key, ids]) => ids.includes(String(key === 'ad_ids_v2' ? row.smart_plus_ad_id ?? row.ad_id : row[keys[key]!])))), size = Number(url.searchParams.get('page_size')), page = Number(url.searchParams.get('page'));
    return answer({ list: list.slice((page - 1) * size, page * size), page_info: { page, page_size: size, total_number: list.length, total_page: Math.ceil(list.length / size) } });
  });
  const dir = await mkdtemp(join(tmpdir(), 'adport-tiktok-copies-')); dirs.push(dir);
  const runtime = await createContext({ engine: new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit'))), providerModules: [{ provider: new TikTokAdsProvider(client, { appId: 'app', secret: 'inert' }), tools: [] }] });
  const call = (tool: string, input: Row) => runtime.registry.call(tool, { provider: 'tiktok', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>;
  return { call, writes, run: async (tool: string, input: Row) => { const pending = await call(tool, input); expect(writes).toEqual([]); return { preview: pending.preview as Row, notices: (pending.preview.review.notices as string[]).join(' '), ...await call(tool, { ...input, pending_operation_id: pending.pending_operation_id }) } as Row; } };
}
const request = expect.stringMatching(/^\d+$/);

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T10:00:00Z') }); });
afterEach(async () => { vi.useRealTimers(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

describe('TikTok copies', () => {
  it('copies a manual campaign with its ad groups and ads', async () => {
    const own = await setup({ 'adgroup/get': [group, { ...group, adgroup_id: 'g2', secondary_status: 'ADGROUP_STATUS_DELETE' }] }), done = await own.run('campaign_duplicate', { campaign_id: 'c1', name: 'Test' });
    expect(own.writes).toEqual([
      { path: 'campaign/create', body: { advertiser_id: ACCOUNT, request_id: request, campaign_name: 'Test', operation_status: 'DISABLE', objective_type: 'TRAFFIC', campaign_type: 'REGULAR_CAMPAIGN', special_industries: ['CREDIT'], budget_optimize_on: false, budget_mode: 'BUDGET_MODE_TOTAL', budget: 500.5, po_number: 'PO-7' } },
      { path: 'adgroup/create', body: {
        advertiser_id: ACCOUNT, request_id: request, campaign_id: 'n1', adgroup_name: 'Readers', operation_status: 'ENABLE', schedule_type: 'SCHEDULE_FROM_NOW', schedule_start_time: '2026-12-26 10:05:00', promotion_type: 'WEBSITE', placement_type: 'PLACEMENT_TYPE_NORMAL', placements: ['PLACEMENT_TIKTOK'],
        comment_disabled: false, video_download_disabled: true, search_result_enabled: false, budget_mode: 'BUDGET_MODE_DAY', budget: 20.25, dayparting: '1'.repeat(336), optimization_goal: 'CLICK', bid_type: 'BID_TYPE_CUSTOM', bid_price: 0.35, billing_event: 'CPC', location_ids: ['2921044'], gender: 'GENDER_UNLIMITED',
        audience_ids: ['88'], operating_systems: ['ANDROID'], pacing: 'PACING_MODE_SMOOTH',
      } },
      { path: 'ad/create', body: { advertiser_id: ACCOUNT, adgroup_id: 'n2', creatives: [{ ad_name: 'Video', operation_status: 'DISABLE', ad_format: 'SINGLE_VIDEO', identity_type: 'CUSTOMIZED_USER', identity_id: '55', video_id: 'v1', image_ids: ['i1'], ad_text: 'Read more', call_to_action: 'LEARN_MORE', landing_page_url: 'https://example.com/?a=1', utm_params: [{ key: 'utm_source', value: 'tiktok' }], creative_auto_enhancement_strategy_list: [] }] } },
    ]);
    expect(done.preview.budgetDeltas.map((item: Row) => [item.toMicros, item.currency])).toEqual([[500_500_000, 'EUR'], [20_250_000, 'EUR'], [350_000, 'EUR']]);
    expect(done.preview.budgetDeltas[2]!.target).toMatch(/" bid$/);
    expect(done.notices).not.toContain('Not copied');
    expect(done.notices).toContain('no longer accepts a custom name');
    expect(done.result.details).toMatchObject({ campaign_id: 'n1', status: 'paused' });
  });

  it('says what every bid of an ad group is', async () => {
    const words = [{ keyword: 'books', match_type: 'PHRASE', keyword_bid_type: 'CUSTOM', keyword_bid: 0.5 }, { keyword: 'novels', match_type: 'PHRASE', keyword_bid_type: 'CUSTOM', keyword_bid: 0.75 }];
    const own = await setup({ 'adgroup/get': [{ ...group, conversion_bid_price: 7.5, search_keywords: words }] }), { preview } = await own.call('ad_group_duplicate', { ad_group_id: 'g1', include: 'nothing' });
    expect(preview.review.fields.filter((field: Row) => field.format === 'money').map((field: Row) => [field.label, field.after])).toEqual([['Daily budget', 20_250_000], ['Bid', 350_000], ['Conversion bid', 7_500_000], ['Highest bid for keywords', 750_000]]);
  });

  it('copies an Upgraded Smart+ campaign through its own endpoints', async () => {
    const own = await setup(SMART), done = await own.run('campaign_duplicate', { campaign_id: 'c1', name: 'Test' });
    expect(own.writes).toEqual([
      { path: 'smart_plus/campaign/create', body: { advertiser_id: ACCOUNT, request_id: request, campaign_name: 'Test', operation_status: 'DISABLE', objective_type: 'WEB_CONVERSIONS', sales_destination: 'WEBSITE', campaign_type: 'REGULAR_CAMPAIGN', budget_optimize_on: true, budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET', budget: 50, budget_auto_adjust_strategy: 'SCALE_BUDGET', scale_budget_setting: { increase_budget: 25, target_cpa: 8 } } },
      { path: 'smart_plus/adgroup/create', body: {
        advertiser_id: ACCOUNT, request_id: request, campaign_id: 'n1', adgroup_name: 'Buyers', operation_status: 'ENABLE', schedule_type: 'SCHEDULE_FROM_NOW', schedule_start_time: '2027-02-01 08:00:00', promotion_type: 'WEBSITE', optimization_goal: 'CONVERT', optimization_event: 'SHOPPING', pixel_id: '99', bid_type: 'BID_TYPE_CUSTOM',
        conversion_bid_price: 7.5, billing_event: 'OCPM', placement_type: 'PLACEMENT_TYPE_AUTOMATIC', targeting_optimization_mode: 'AUTOMATIC', suggestion_audience_enabled: false, targeting_spec: { location_ids: ['6252001'], spc_audience_age: 'OVER_EIGHTEEN' },
      } },
      { path: 'smart_plus/ad/create', body: { advertiser_id: ACCOUNT, adgroup_id: 'n2', ad_name: 'Post', operation_status: 'ENABLE', landing_page_url_list: [{ landing_page_url: 'https://example.com/' }], creative_list: [{ creative_info: { ad_format: 'SINGLE_VIDEO', tiktok_item_id: '777', identity_type: 'TT_USER', identity_id: 'tt1' } }], ad_configuration: { call_to_action_id: '4242', creative_auto_enhancement_strategy_list: [], tracking_info: { tracking_pixel_id: '99' } } } },
    ]);
    expect(done.preview.budgetDeltas.map((item: Row) => item.toMicros)).toEqual([50_000_000, 7_500_000]);
    expect(done.preview.budgetDeltas[1]!.target).toBe('copied ad group "Buyers" conversion bid');
    expect(done.notices).toContain('may raise the daily budget of campaign "Sales" by 25');
    expect(done.notices).toContain('1 of 2 creatives of ad "Post" are off and not copied');
    expect(done.notices).not.toContain('Not copied');
  });

  it('takes new dates in UTC and keeps the copied ad group paused', async () => {
    const own = await setup();
    await own.run('ad_group_duplicate', { ad_group_id: 'g1', include: 'nothing', start_time: '2027-01-01T00:00:00+01:00', end_time: '2027-01-31T00:00:00Z' });
    expect(own.writes).toHaveLength(1);
    expect(own.writes[0]!.body).toMatchObject({ campaign_id: 'c1', adgroup_name: 'Readers - Copy', operation_status: 'DISABLE', schedule_type: 'SCHEDULE_START_END', schedule_start_time: '2026-12-31 23:00:00', schedule_end_time: '2027-01-31 00:00:00' });
  });

  const total = { ...group, budget_mode: 'BUDGET_MODE_TOTAL', schedule_type: 'SCHEDULE_START_END', schedule_end_time: '2027-03-01 00:00:00' }, daily = { budget_optimize_on: true, budget_mode: 'BUDGET_MODE_DAY', budget_auto_adjust_strategy: 'UNSET' };
  it.each<[string, Record<string, Row[]>, Row, string]>([
    ['ad_group_duplicate', { 'adgroup/get': [total] }, { ad_group_id: 'g1', end_time: null }, 'needs an end, because it has a total budget'],
    ['campaign_duplicate', { 'adgroup/get': [total] }, { campaign_id: 'c1', name: 'Test', end_time: null }, 'needs an end, because it has a total budget'],
    ['ad_group_duplicate', { ...SMART, 'smart_plus/campaign/get': [{ ...smartCampaign, ...daily }], 'smart_plus/adgroup/get': [{ ...smartGroup, schedule_type: 'SCHEDULE_START_END' }] }, { ad_group_id: 'g1', end_time: null }, 'only a dynamic daily budget'],
    // The budget of the campaign that the copy goes to decides.
    ['ad_group_duplicate', { ...SMART, 'campaign/get': [smart(smartCampaign), smart({ ...smartCampaign, campaign_id: 'c2' })], 'smart_plus/campaign/get': [smartCampaign, { ...smartCampaign, ...daily, campaign_id: 'c2' }] }, { ad_group_id: 'g1', to_campaign_id: 'c2' }, 'only a dynamic daily budget'],
    ['ad_group_duplicate', {}, { ad_group_id: 'g1', start_time: '2028-01-02T00:00:00Z' }, 'no start after January 1, 2028'],
    ['ad_group_duplicate', {}, { ad_group_id: 'g1', end_time: '2038-01-02T00:00:00Z' }, 'no end after January 1, 2038'],
    ['campaign_duplicate', {}, { campaign_id: 'c1', name: 'Test 🚀' }, 'takes no emoji'],
    ['campaign_duplicate', {}, { campaign_id: 'c1', name: '春'.repeat(257) }, 'up to 512 characters'],
    ['ad_duplicate', {}, { ad_id: 'a1', name: 'a'.repeat(513) }, 'up to 512 characters'],
  ])('refuses in the preview what TikTok would refuse: %s %#', async (tool, data, input, message) => {
    const own = await setup(data);
    await expect(own.call(tool, input)).rejects.toThrow(message);
    expect(own.writes).toEqual([]);
  });

  it('notices a change between the preview and the approval', async () => {
    const rows = [{ ...campaign }], own = await setup({ 'campaign/get': rows }), input = { campaign_id: 'c1', name: 'Test' }, pending = await own.call('campaign_duplicate', input);
    rows[0]!.budget = 900;
    await expect(own.call('campaign_duplicate', { ...input, pending_operation_id: pending.pending_operation_id })).rejects.toThrow();
    expect(own.writes).toEqual([]);
  });

  it('sends no own budget to an ad group that shares the campaign budget', async () => {
    const own = await setup({ 'campaign/get': [{ ...campaign, budget_optimize_on: true, budget_mode: 'BUDGET_MODE_DAY' }], 'adgroup/get': [{ ...group, budget_mode: 'BUDGET_MODE_INFINITE', budget: 0 }] }), { preview } = await own.run('ad_group_duplicate', { ad_group_id: 'g1', include: 'nothing' });
    expect(own.writes[0]!.body).toMatchObject({ budget_mode: 'BUDGET_MODE_INFINITE', budget: 0 });
    expect(preview.budgetDeltas).toHaveLength(1);
  });

  it('names what an ad group copy leaves out', async () => {
    const own = await setup({ 'adgroup/get': [{ ...group, saved_audience_id: '31', auto_targeting_enabled: true, split_test_group_id: '5', scheduled_budget: 30, new_setting: 'ON' }] }), { notices } = await own.run('ad_group_duplicate', { ad_group_id: 'g1', include: 'nothing' });
    for (const text of ['settings of its saved audience, but not the link', 'Not copied: automatic targeting', 'Not copied: the split test', 'Not copied: the scheduled budget change', 'Not copied: new setting']) expect(notices).toContain(text);
    expect(own.writes[0]!.body).not.toHaveProperty('saved_audience_id');
  });

  it('copies custom targeting and an own budget of Smart+, and names its inventory filter', async () => {
    const row = { ...smartGroup, budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET', budget: 30, targeting_optimization_mode: 'MANUAL', targeting_spec: { ...smartGroup.targeting_spec, brand_safety_type: 'STANDARD_INVENTORY', actions: [{ action_scene: 'VIDEO_RELATED', action_period: 0, action_category_ids: ['13'], video_user_actions: ['LIKED'] }] } };
    const own = await setup({ ...SMART, 'smart_plus/campaign/get': [{ ...smartCampaign, budget_optimize_on: false, budget_mode: 'BUDGET_MODE_INFINITE', budget: 0, budget_auto_adjust_strategy: 'UNSET' }], 'smart_plus/adgroup/get': [row] }), { notices } = await own.run('ad_group_duplicate', { ad_group_id: 'g1', include: 'nothing' });
    expect(own.writes[0]!.body).toMatchObject({ budget: 30, budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET', targeting_optimization_mode: 'MANUAL', targeting_spec: { location_ids: ['6252001'], age_groups: ['AGE_18_24'], spending_power: 'ALL', actions: [{ action_scene: 'VIDEO_RELATED', action_period: 0, action_category_ids: ['13'], video_user_actions: ['LIKED'] }] } });
    expect(own.writes[0]!.body).not.toHaveProperty('suggestion_audience_enabled');
    expect(notices).toContain('Not copied: the inventory filter');
  });

  it('keeps every suggestion of automatic targeting', async () => {
    const targeting_spec = { location_ids: ['6252001'], age_groups: ['AGE_18_24'], purchase_intention_keyword_ids: ['71'], actions: [{ action_scene: 'VIDEO_RELATED', action_period: 7 }] }, own = await setup({ ...SMART, 'smart_plus/adgroup/get': [{ ...smartGroup, suggestion_audience_enabled: true, targeting_spec }] });
    await own.run('ad_group_duplicate', { ad_group_id: 'g1', include: 'nothing' });
    expect(own.writes[0]!.body).toMatchObject({ suggestion_audience_enabled: true, targeting_spec });
  });

  it('copies an ad from a post without repeating what the post brings', async () => {
    const own = await setup({ 'ad/get': [{ ...ad, identity_type: 'TT_USER', tiktok_item_id: '777', item_duet_status: 'ENABLE', call_to_action_id: '4242' }] });
    await own.run('ad_duplicate', { ad_id: 'a1' });
    expect(own.writes[0]!.body.creatives[0]).toEqual({ ad_name: 'Video - Copy', operation_status: 'DISABLE', ad_format: 'SINGLE_VIDEO', identity_type: 'TT_USER', identity_id: '55', tiktok_item_id: '777', promotional_music_disabled: false, item_duet_status: 'ENABLE', call_to_action_id: '4242', landing_page_url: 'https://example.com/?a=1', utm_params: [{ key: 'utm_source', value: 'tiktok' }], creative_auto_enhancement_strategy_list: [] });
  });

  it('keeps long page IDs exact', async () => {
    const own = await setup({}, undefined, JSON.stringify({ code: 0, message: 'OK', data: { list: [{ ...ad, landing_page_url: null, page_id: 'PAGE' }] } }).replace('"PAGE"', '7123456789012345679'));
    await own.run('ad_duplicate', { ad_id: 'a1' });
    expect(own.writes[0]!.body.creatives[0].page_id).toBe('7123456789012345679');
  });

  it('gives the name of a custom Smart+ identity to the whole ad', async () => {
    const own = await setup({ ...SMART, 'smart_plus/ad/get': [{ ...smartAd, creative_list: [{ creative_info: { ad_format: 'SINGLE_VIDEO', video_info: { video_id: 'v1' }, image_info: [{ web_uri: 'i1' }], identity_type: 'CUSTOMIZED_USER', identity_id: '55' } }], ad_configuration: {} }] });
    await own.run('ad_duplicate', { ad_id: 'a1' });
    expect(own.writes[0]!.body).toMatchObject({ creative_list: [{ creative_info: { ad_format: 'SINGLE_VIDEO', video_info: { video_id: 'v1' }, image_info: [{ web_uri: 'i1' }] } }], ad_configuration: { identity_type: 'CUSTOMIZED_USER', identity_id: '55' } });
    expect(own.writes[0]!.body.creative_list[0].creative_info).not.toHaveProperty('identity_id');
  });

  it('copies into another parent only when it fits', async () => {
    const other = { ...campaign, campaign_id: 'c2', campaign_name: 'Other' }, same = await setup({ 'campaign/get': [campaign, other] });
    await same.run('ad_group_duplicate', { ad_group_id: 'g1', to_campaign_id: 'c2', include: 'nothing' });
    expect(same.writes[0]!.body.campaign_id).toBe('c2');
    for (const [change, message] of [[{ objective_type: 'REACH' }, 'another objective type'], [{ budget_optimize_on: true }, 'another budget setup'], [{ campaign_automation_type: 'UPGRADED_SMART_PLUS' }, 'does not mix']] as const) {
      const own = await setup({ 'campaign/get': [campaign, { ...other, ...change }], 'smart_plus/campaign/get': [{ ...smartCampaign, campaign_id: 'c2' }] });
      await expect(own.call('ad_group_duplicate', { ad_group_id: 'g1', to_campaign_id: 'c2' })).rejects.toThrow(message);
    }
    const ads = await setup({ 'adgroup/get': [group, { ...group, adgroup_id: 'g2', promotion_type: 'APP_ANDROID' }] });
    await expect(ads.call('ad_duplicate', { ad_id: 'a1', to_ad_group_id: 'g2' })).rejects.toThrow('another promotion type');
    const single = await setup({ ...SMART, 'smart_plus/campaign/get': [{ ...smartCampaign, smart_plus_adgroup_mode: 'SINGLE' }] });
    await expect(single.call('ad_group_duplicate', { ad_group_id: 'g1' })).rejects.toThrow('only one ad group');
  });

  it('says that manual sales campaigns close, and refuses them from 2027', async () => {
    const own = await setup({ 'campaign/get': [{ ...campaign, objective_type: 'WEB_CONVERSIONS' }] });
    expect(JSON.stringify(await own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Test' }))).toContain('nothing can be added to the copy');
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
    await expect(own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Test' })).rejects.toThrow('since January 1, 2027');
  });

  it.each([
    [{ campaign_automation_type: 'SMART_PLUS' }, 'of the old kind'], [{ campaign_system_origin: 'PROMOTE' }, 'comes from Promote'], [{ objective_type: 'RF_REACH' }, 'reserved price'],
    [{ operation_status: 'DELETE' }, 'was not found'], [{ secondary_status: 'CAMPAIGN_STATUS_DELETE' }, 'was not found'], [{ advertiser_id: '7000000000000000002' }, 'was not found'],
  ])('refuses the campaign %j before approval', async (change, message) => {
    const own = await setup({ 'campaign/get': [{ ...campaign, ...change }] });
    await expect(own.call('campaign_duplicate', { campaign_id: 'c1', name: 'Test' })).rejects.toThrow(message);
    expect(own.writes).toEqual([]);
  });

  it('refuses ads that TikTok does not return completely', async () => {
    await expect((await setup({ 'ad/get': [{ ...ad, is_aco: true }] })).call('ad_duplicate', { ad_id: 'a1' })).rejects.toThrow('automated ad');
    await expect((await setup({ ...SMART, 'smart_plus/ad/get': [{ ...smartAd, creative_list: [smartAd.creative_list[1]] }] })).call('ad_duplicate', { ad_id: 'a1' })).rejects.toThrow('all creatives');
    await expect((await setup({ 'ad/get': [{ ...ad, advertiser_id: '7000000000000000002' }] })).call('ad_duplicate', { ad_id: 'a1' })).rejects.toThrow('was not found');
  });

  it('pages through ad groups and reports what TikTok refuses inside', async () => {
    const own = await setup({ 'adgroup/get': [...Array.from({ length: 100 }, (_, index) => ({ ...group, adgroup_id: `x${index}`, operation_status: 'DELETE' })), group] }, 'ad/create'), done = await own.run('campaign_duplicate', { campaign_id: 'c1', name: 'Test' });
    expect(done.result.details.copied).toMatchObject([{ level: 'ad_group', id: 'n2', source_id: 'g1' }]);
    expect(done.result.details.failed).toMatchObject([{ level: 'ad', source_id: 'a1', message: expect.stringContaining('Not accepted') }]);
  });
});
