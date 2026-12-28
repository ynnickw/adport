import { describe, expect, it } from 'vitest';
import { TikTokClient } from '../src/client.js';
import { TikTokAdsProvider } from '../src/provider.js';
import { tiktokTools } from '../src/tools.js';

type Row = Record<string, unknown>;
type Call = { path: string; query: URLSearchParams; body: Row };

/** `records` maps a path to its data, or to the full envelope when it has a `code`. An array is answered in order. */
function fixture(records: Record<string, unknown>) {
  const calls: Call[] = [], queues = new Map(Object.entries(records).filter(([, value]) => Array.isArray(value)).map(([path, value]) => [path, [...value as unknown[]]]));
  const provider = new TikTokAdsProvider(new TikTokClient({ accessToken: 'test-token' }, (async (url: string | URL, init: RequestInit = {}) => {
    const parsed = new URL(String(url)), path = parsed.pathname.replace('/open_api/v1.3/', '').replace(/\/$/, '');
    calls.push({ path, query: parsed.searchParams, body: typeof init.body === 'string' ? JSON.parse(init.body) : {} });
    const answer = (queues.has(path) ? queues.get(path)!.shift() : records[path]) as Row | undefined;
    return Response.json(answer && 'code' in answer ? answer : { code: 0, message: 'OK', data: answer ?? (path.endsWith('/get') ? { list: [] } : {}) });
  }) as typeof fetch), { appId: 'test', secret: 'test' });
  const tools = tiktokTools(provider);
  const op = (tool: string, input: Row, kind: 'create' | 'update' | 'remove' = 'update') => {
    const { account_id, ...payload } = tools.find(definition => definition.name === tool)!.input.parse({ account_id: '1', ...input }) as Row;
    return { tool, provider: 'tiktok', accountId: String(account_id), kind, payload };
  };
  const posts = () => calls.filter(call => Object.keys(call.body).length).map(call => [call.path, call.body] as const);
  const query = (path: string) => Object.fromEntries(calls.find(call => call.path === path)!.query);
  return { provider, posts, query, tools, op };
}

const guard = { forcePausedCreation: true };
const campaign = { campaign_id: '3', advertiser_id: '1', campaign_name: 'Sales', objective_type: 'WEB_CONVERSIONS', operation_status: 'DISABLE', budget_mode: 'BUDGET_MODE_INFINITE', budget: 0, campaign_automation_type: 'UPGRADED_SMART_PLUS' };
const group = { adgroup_id: '2', advertiser_id: '1', campaign_id: '3', adgroup_name: 'Group', operation_status: 'DISABLE', budget_mode: 'BUDGET_MODE_DAY', budget: 50, conversion_bid_price: 5, promotion_type: 'WEBSITE', optimization_goal: 'CONVERT', languages: ['de'], campaign_automation_type: 'UPGRADED_SMART_PLUS' };
const refusal = (message: string) => ({ code: 40002, message, data: {} });

// Request and response shapes: /smart_plus/{campaign,adgroup,ad}/* in TikTok's v1.3 reference, read 2026-12-23.
describe('TikTok Upgraded Smart+ campaigns', () => {
  it.each([
    [{ objective_type: 'WEB_CONVERSIONS' }, { sales_destination: 'WEBSITE' }],
    [{ objective_type: 'WEB_CONVERSIONS', catalog_enabled: true }, { sales_destination: 'WEBSITE', catalog_enabled: true, catalog_type: 'ECOMMERCE' }],
    [{ objective_type: 'APP_PROMOTION', app_promotion_type: 'APP_INSTALL' }, { app_promotion_type: 'APP_INSTALL' }],
    [{ objective_type: 'LEAD_GENERATION' }, {}],
  ])('creates %o paused, with budgets on the ad groups', async (input, extra) => {
    const { provider, posts, op } = fixture({ 'smart_plus/campaign/create': { campaign_id: '9' } }), write = op('tiktok_create_campaign', { campaign_name: 'New', budget: 50, ...input }, 'create');
    const preview = await provider.previewWrite(write, guard);
    expect(preview.summary).toContain('Upgraded Smart+');
    expect(preview.coercions).toHaveLength(1);
    expect(preview.budgetDeltas).toEqual([{ target: 'new campaign "New" daily budget', toMicros: 50_000_000 }]);
    expect(posts()).toEqual([]);
    expect(await provider.applyWrite(write, guard)).toEqual({ applied: true, resourceIds: ['9'] });
    expect(posts()).toEqual([['smart_plus/campaign/create', { advertiser_id: '1', request_id: expect.stringMatching(/^\d{1,19}$/), campaign_name: 'New', objective_type: input.objective_type, ...extra, budget_optimize_on: false, budget_mode: 'BUDGET_MODE_DAY', budget: 50, operation_status: 'DISABLE' }]]);
  });
  it('uses a new request ID for every campaign, because TikTok ignores repeated ones', async () => {
    const { provider, posts, op } = fixture({ 'smart_plus/campaign/create': { campaign_id: '9' } }), write = op('tiktok_create_campaign', { campaign_name: 'New', budget: 50, objective_type: 'LEAD_GENERATION' }, 'create');
    await provider.applyWrite(write, guard); await provider.applyWrite(write, guard);
    expect(new Set(posts().map(([, body]) => body.request_id)).size).toBe(2);
  });
  it('keeps the other objectives on the regular endpoint and checks options that belong to Smart+', async () => {
    const { provider, posts, op } = fixture({ 'campaign/create': { campaign_id: '9' } }), create = (input: Row) => op('tiktok_create_campaign', { campaign_name: 'New', budget: 50, ...input }, 'create');
    expect(await provider.applyWrite(create({ objective_type: 'TRAFFIC' }), guard)).toEqual({ applied: true, resourceIds: ['9'] });
    expect(posts()).toEqual([['campaign/create', { advertiser_id: '1', campaign_name: 'New', objective_type: 'TRAFFIC', budget_mode: 'BUDGET_MODE_DAY', budget: 50, operation_status: 'DISABLE' }]]);
    expect(() => create({ objective_type: 'PRODUCT_SALES' })).toThrow();
    expect(() => create({ objective_type: 'APP_PROMOTION' })).toThrow('app_promotion_type is required');
    expect(() => create({ objective_type: 'TRAFFIC', budget_optimize_on: true })).toThrow('budget_optimize_on needs');
    expect(() => create({ objective_type: 'LEAD_GENERATION', budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET' })).toThrow('needs budget_optimize_on');
    expect(() => create({ objective_type: 'LEAD_GENERATION', budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET', budget_optimize_on: true })).not.toThrow();
  });
  it('changes budgets, status and names, and deletes, through the Smart+ endpoints', async () => {
    const { provider, posts, op } = fixture({ 'campaign/get': { list: [{ ...campaign, budget_mode: 'BUDGET_MODE_DAY', budget: 40 }] }, 'smart_plus/campaign/status/update': { campaign_list: [{ campaign_id: '3' }], error_list: [] } });
    expect((await provider.previewWrite(op('tiktok_set_budget', { campaign_id: '3', budget: 60 }), guard)).budgetDeltas).toEqual([{ target: 'campaign "Sales" daily budget', fromMicros: 40_000_000, toMicros: 60_000_000 }]);
    await provider.applyWrite(op('tiktok_set_budget', { campaign_id: '3', budget: 60 }), guard);
    expect(await provider.applyWrite(op('tiktok_set_campaign_status', { campaign_ids: ['3'], operation_status: 'ENABLE' }), guard)).toEqual({ applied: true, resourceIds: ['3'] });
    expect(await provider.applyWrite(op('tiktok_delete_entity', { entity: 'campaign', resource_id: '3' }, 'remove'), guard)).toEqual({ applied: true, resourceIds: ['3'] });
    expect(posts()).toEqual([
      ['smart_plus/campaign/update', { advertiser_id: '1', campaign_id: '3', budget: 60 }],
      ['smart_plus/campaign/status/update', { advertiser_id: '1', campaign_ids: ['3'], operation_status: 'ENABLE' }],
      ['smart_plus/campaign/status/update', { advertiser_id: '1', campaign_ids: ['3'], operation_status: 'DELETE' }],
    ]);
  });
  it('changes the budget of a manual campaign through the regular endpoint, also when TikTok leaves out the advertiser', async () => {
    const { provider, posts, op } = fixture({ 'campaign/get': { list: [{ ...campaign, advertiser_id: undefined, campaign_automation_type: 'MANUAL', budget_mode: 'BUDGET_MODE_DAY', budget: 40 }] } });
    await provider.applyWrite(op('tiktok_set_budget', { campaign_id: '3', budget: 60 }), guard);
    expect(posts()).toEqual([['campaign/update', { advertiser_id: '1', campaign_id: '3', budget: 60 }]]);
  });
  it('reports the items TikTok refused although it answered with success', async () => {
    const list = ['3', '4', '5'].map(campaign_id => ({ ...campaign, campaign_id, ...(campaign_id === '5' ? { campaign_automation_type: 'MANUAL' } : {}) }));
    const refused = { error_list: [{ campaign_id: '4', error_message: 'No quota left' }] };
    const some = fixture({ 'campaign/get': { list }, 'smart_plus/campaign/status/update': refused });
    expect(await some.provider.applyWrite(some.op('tiktok_set_campaign_status', { campaign_ids: ['3', '4', '5'], operation_status: 'ENABLE' }), guard)).toEqual({ applied: true, resourceIds: ['3', '5'], details: { not_changed: [{ id: '4', reason: 'No quota left' }] }, warnings: [expect.stringContaining('1 of 3')] });
    expect(some.posts().map(([path, body]) => [path, body.campaign_ids])).toEqual([['campaign/status/update', ['5']], ['smart_plus/campaign/status/update', ['3', '4']]]);
    const all = fixture({ 'campaign/get': { list }, 'smart_plus/campaign/status/update': refused });
    await expect(all.provider.applyWrite(all.op('tiktok_set_campaign_status', { campaign_ids: ['4'], operation_status: 'ENABLE' }), guard)).rejects.toThrow('changed nothing: No quota left');
    // The manual campaign was already changed when TikTok turned down the Smart+ request.
    const mixed = fixture({ 'campaign/get': { list }, 'smart_plus/campaign/status/update': refusal('Not allowed') });
    expect(await mixed.provider.applyWrite(mixed.op('tiktok_set_campaign_status', { campaign_ids: ['3', '5'], operation_status: 'DISABLE' }), guard)).toMatchObject({ resourceIds: ['5'], details: { not_changed: [{ id: '3', reason: expect.stringContaining('Not allowed') }] } });
  });
  it('forces a pause on raw Smart+ creation and refuses endpoints that cannot create anything paused', async () => {
    const { provider } = fixture({}), raw = (path: string) => provider.previewWrite({ tool: 'tiktok_api_create', provider: 'tiktok', accountId: '1', kind: 'create', payload: { path, body: { name: 'New' } } }, guard);
    for (const path of ['campaign/spc/create', 'smart_plus/campaign/create', 'smart_plus/adgroup/create', 'smart_plus/ad/create']) expect((await raw(path)).changes[0]).toContain('"operation_status":"DISABLE"');
    for (const path of ['campaign/gmv_max/create', 'campaign/gmv_max/session/create', 'business/spark_ad/create', 'ad/aco/create', 'adgroup/rf/create']) await expect(raw(path)).rejects.toThrow('cannot create anything paused');
    for (const path of ['campaign/copy/task/create', 'smart_plus/campaign/copy/task/create']) await expect(raw(path)).rejects.toThrow('use campaign_duplicate');
  });
});

describe('TikTok Upgraded Smart+ ad groups', () => {
  const base = { campaign_id: '3', adgroup_name: 'New', promotion_type: 'WEBSITE', placement_type: 'PLACEMENT_TYPE_AUTOMATIC', budget_mode: 'BUDGET_MODE_DAY', budget: 50, optimization_goal: 'CONVERT', pixel_id: '77', optimization_event: 'ON_WEB_ORDER', billing_event: 'OCPM', bid_type: 'BID_TYPE_NO_BID', schedule_type: 'SCHEDULE_START_END', schedule_start_time: '2099-01-01 00:00:00', schedule_end_time: '2099-02-01 00:00:00', targeting: { location_ids: ['2921044'], age_groups: ['AGE_25_34'], dayparting: '1'.repeat(336) } };
  const setup = (parent: Row = campaign) => fixture({ 'campaign/get': { list: [parent] }, 'smart_plus/adgroup/create': { adgroup_id: '2', campaign_id: '3' } });
  it('nests the targeting, keeps it strict and creates the group paused', async () => {
    const { provider, posts, op } = setup(), write = op('tiktok_create_ad_group', { ...base, pacing: 'PACING_MODE_SMOOTH', operation_status: 'ENABLE' }, 'create');
    const preview = await provider.previewWrite(write, guard);
    expect(preview.coercions).toEqual(['pacing left out: Upgraded Smart+ has no pacing setting', expect.stringContaining('DISABLE')]);
    expect(preview.changes).toHaveLength(1);
    expect(preview.budgetDeltas).toEqual([{ target: 'new ad group "New" daily budget', toMicros: 50_000_000 }]);
    expect(await provider.applyWrite(write, guard)).toEqual({ applied: true, resourceIds: ['2'] });
    const { targeting, ...fields } = base;
    expect(posts()).toEqual([['smart_plus/adgroup/create', { ...fields, advertiser_id: '1', request_id: expect.stringMatching(/^\d{1,19}$/), targeting_optimization_mode: 'MANUAL', targeting_spec: { location_ids: ['2921044'], age_groups: ['AGE_25_34'] }, dayparting: targeting.dayparting, operation_status: 'DISABLE' }]]);
  });
  it('sends suggestions in automatic mode and refuses targeting that TikTok would ignore', async () => {
    const { provider, posts, op } = setup(), create = (targeting: Row, mode = 'AUTOMATIC') => op('tiktok_create_ad_group', { ...base, targeting_optimization_mode: mode, targeting }, 'create');
    await provider.applyWrite(create({ location_ids: ['1'], gender: 'GENDER_FEMALE' }), guard);
    await provider.applyWrite(create({ location_ids: ['1'], languages: ['de'] }), guard);
    expect(posts().map(([, body]) => body.suggestion_audience_enabled)).toEqual([true, false]);
    await expect(provider.previewWrite(create({ location_ids: ['1'], network_types: ['WIFI'] }), guard)).rejects.toThrow('ignores network_types');
    await expect(provider.previewWrite(create({ location_ids: ['1'], zipcode_ids: ['2'] }, 'MANUAL'), guard)).rejects.toThrow('postal codes');
    await expect(provider.previewWrite(create({ languages: ['de'] }), guard)).rejects.toThrow('location_ids');
  });
  it('takes the budget from the campaign only when the campaign shares it', async () => {
    const { budget: _budget, budget_mode: _mode, ...noBudget } = base, shared = { ...campaign, budget_optimize_on: true, budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET', budget: 100 }, open = { schedule_type: 'SCHEDULE_FROM_NOW', schedule_end_time: undefined };
    const own = setup(), cbo = setup(shared), input = (value: Row) => own.op('tiktok_create_ad_group', value, 'create');
    await expect(own.provider.previewWrite(input(noBudget), guard)).rejects.toThrow('budget and budget_mode are required');
    await expect(cbo.provider.previewWrite(input(base), guard)).rejects.toThrow('leave out budget');
    await cbo.provider.applyWrite(input({ ...noBudget, ...open }), guard);
    expect(cbo.posts()[0]![1]).not.toHaveProperty('budget');
    // SCHEDULE_FROM_NOW is documented only for dynamic daily budgets.
    await expect(own.provider.previewWrite(input({ ...base, ...open }), guard)).rejects.toThrow('needs an end date');
    await expect(own.provider.previewWrite(input({ ...base, ...open, budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET' }), guard)).resolves.toBeDefined();
  });
  it('says that TikTok is closing manual sales, app and lead campaigns, but not Search or other campaigns', async () => {
    for (const [fields, notice] of [[{ objective_type: 'PRODUCT_SALES' }, true], [{ objective_type: 'APP_PROMOTION' }, true], [{ is_search_campaign: true }, false], [{ objective_type: 'TRAFFIC' }, false]] as const) {
      const { provider, op } = setup({ ...campaign, campaign_automation_type: 'MANUAL', ...fields });
      const preview = await provider.previewWrite(op('tiktok_create_ad_group', { ...base, pacing: 'PACING_MODE_SMOOTH' }, 'create'), guard);
      expect(preview.changes[0]).toContain('POST /adgroup/create');
      expect(preview.changes.some(line => line.includes('January 1, 2027'))).toBe(notice);
      await expect(provider.previewWrite(op('tiktok_create_ad_group', base, 'create'), guard)).rejects.toThrow('pacing are required');
      await expect(provider.previewWrite(op('tiktok_create_ad_group', { ...base, pacing: 'PACING_MODE_SMOOTH', targeting_optimization_mode: 'AUTOMATIC' }, 'create'), guard)).rejects.toThrow('only in Upgraded Smart+');
    }
  });
  it('sends the whole targeting when one setting changes', async () => {
    const current = { adgroup_id: '2', targeting_optimization_mode: 'AUTOMATIC', suggestion_audience_enabled: false, targeting_spec: { location_ids: ['1'], age_groups: ['AGE_18_24'], spc_audience_age: 'OVER_EIGHTEEN', languages: [] } };
    const { provider, posts, op } = fixture({ 'adgroup/get': { list: [group] }, 'smart_plus/adgroup/get': { list: [current] } }), change = (input: Row) => op('tiktok_update_targeting', { ad_group_id: '2', ...input });
    expect((await provider.previewWrite(change({ targeting: { languages: ['de'] } }), guard)).changes).toEqual(['~ ad group 2 languages not set → ["de"]']);
    await provider.applyWrite(change({ targeting: { languages: ['de'] } }), guard);
    expect(posts()).toEqual([['smart_plus/adgroup/update', { advertiser_id: '1', adgroup_id: '2', targeting_optimization_mode: 'AUTOMATIC', suggestion_audience_enabled: false, targeting_spec: { location_ids: ['1'], age_groups: ['AGE_18_24'], spc_audience_age: 'OVER_EIGHTEEN', languages: ['de'] } }]]);
    await expect(provider.previewWrite(change({ targeting: { network_types: ['WIFI'] } }), guard)).rejects.toThrow('ignores network_types');
    expect((await provider.previewWrite(change({ targeting: { network_types: ['WIFI'] }, targeting_optimization_mode: 'MANUAL' }), guard)).changes).toEqual(['~ ad group 2 targeting_optimization_mode AUTOMATIC → MANUAL', '~ ad group 2 network_types not set → ["WIFI"]']);
  });
  // The targeting_spec fields of /smart_plus/adgroup/update/ that count only for manual targeting, v1.3 reference read 2026-12-28.
  it('shows what automatic targeting ignores or only takes as a suggestion, and no longer sends it', async () => {
    const targeting_spec = { location_ids: ['1'], gender: 'GENDER_FEMALE', audience_ids: ['8'], network_types: ['WIFI'], spending_power: 'HIGH', household_income: [], smart_audience_enabled: false, excluded_audience_ids: ['9'] };
    const { provider, posts, op } = fixture({ 'adgroup/get': { list: [group] }, 'smart_plus/adgroup/get': { list: [{ adgroup_id: '2', targeting_optimization_mode: 'MANUAL', targeting_spec }] } }), write = op('tiktok_update_targeting', { ad_group_id: '2', targeting: { languages: ['de'] }, targeting_optimization_mode: 'AUTOMATIC' });
    expect((await provider.previewWrite(write, guard)).changes).toEqual([
      '~ ad group 2 targeting_optimization_mode MANUAL → AUTOMATIC',
      '~ ad group 2 languages not set → ["de"]',
      '- ad group 2 network_types ["WIFI"] is removed: TikTok ignores it with automatic targeting',
      '- ad group 2 spending_power "HIGH" is removed: TikTok ignores it with automatic targeting',
      '! With automatic targeting, TikTok treats gender, audience_ids only as suggestions. Ads can also reach other people.',
    ]);
    await provider.applyWrite(write, guard);
    expect(posts()).toEqual([['smart_plus/adgroup/update', { advertiser_id: '1', adgroup_id: '2', targeting_optimization_mode: 'AUTOMATIC', suggestion_audience_enabled: true, targeting_spec: { location_ids: ['1'], gender: 'GENDER_FEMALE', audience_ids: ['8'], excluded_audience_ids: ['9'], languages: ['de'] } }]]);
  });
  it('changes budget, bids, dates and status on the Smart+ endpoints', async () => {
    const setupGroup = (fields: Row = {}, parent: Row = campaign) => fixture({ 'campaign/get': { list: [parent] }, 'adgroup/get': { list: [{ ...group, schedule_type: 'SCHEDULE_START_END', schedule_start_time: '2020-01-01 00:00:00', schedule_end_time: '2098-01-01 00:00:00', ...fields }] } });
    const { provider, posts, op } = setupGroup();
    await provider.applyWrite(op('tiktok_set_ad_group_budget', { ad_group_id: '2', budget: 60 }), guard);
    const bid = await provider.previewWrite(op('tiktok_set_ad_group_bidding', { ad_group_id: '2', conversion_bid_price: 6 }), guard);
    expect(bid.changes.at(-1)).toBe('! TikTok applies this to every ad group in the campaign.');
    expect(bid.budgetDeltas).toEqual([{ target: 'ad group 2 conversion_bid_price', fromMicros: 5_000_000, toMicros: 6_000_000 }]);
    await provider.applyWrite(op('tiktok_set_ad_group_schedule', { ad_group_id: '2', end_time: '2099-01-01 00:00:00' }), guard);
    await provider.applyWrite(op('tiktok_set_ad_group_status', { ad_group_ids: ['2'], operation_status: 'DISABLE' }), guard);
    expect(posts()).toEqual([
      ['smart_plus/adgroup/update', { advertiser_id: '1', adgroup_id: '2', budget: 60 }],
      ['smart_plus/adgroup/update', { advertiser_id: '1', adgroup_id: '2', schedule_end_time: '2099-01-01 00:00:00' }],
      ['smart_plus/adgroup/status/update', { advertiser_id: '1', adgroup_ids: ['2'], operation_status: 'DISABLE' }],
    ]);
    const open = op('tiktok_set_ad_group_schedule', { ad_group_id: '2', end_time: null });
    await expect(provider.previewWrite(open, guard)).rejects.toThrow('needs an end date unless');
    const shared = setupGroup({ budget_mode: 'BUDGET_MODE_INFINITE', budget: 0 }, { ...campaign, budget_mode: 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET' });
    await expect(shared.provider.previewWrite(open, guard)).resolves.toBeDefined();
    await expect(shared.provider.previewWrite(op('tiktok_set_ad_group_budget', { ad_group_id: '2', budget: 60 }), guard)).rejects.toThrow('tiktok_set_budget');
  });
});

describe('TikTok Upgraded Smart+ ads', () => {
  const cta = { recommend_assets: [{ asset_content: 'Learn more', asset_ids: ['201', '202'] }, { asset_content: 'Shop now', asset_ids: ['203'] }] };
  const records = { 'campaign/get': { list: [campaign] }, 'adgroup/get': { list: [group] }, 'creative/cta/recommend': cta, 'creative/portfolio/create': { creative_portfolio_id: '88' }, 'smart_plus/ad/create': { smart_plus_ad_id: '4' }, 'identity/info': { identity_info: { available_status: 'AVAILABLE' } } };
  const video = { ad_name: 'Video', ad_format: 'SINGLE_VIDEO', ad_text: 'Copy', identity_type: 'TT_USER', identity_id: 'profile', video_id: 'video1', image_ids: ['cover1'], landing_page_url: 'https://example.com/' };
  const create = (f: ReturnType<typeof fixture>, ...creatives: Row[]) => f.op('tiktok_create_ads', { ad_group_id: '2', creatives }, 'create');
  it('creates an ad from a profile with a dynamic call to action in the language of the ad group', async () => {
    const f = fixture(records), write = create(f, video), preview = await f.provider.previewWrite(write, guard);
    expect(preview.changes).toEqual([expect.stringContaining('+ POST /smart_plus/ad/create'), '+ call to action of "Video": TikTok chooses per viewer from "Learn more", "Shop now"']);
    expect(f.posts()).toEqual([]);
    expect(f.query('creative/cta/recommend')).toEqual({ advertiser_id: '1', new_version: 'true', objective_type: 'WEB_CONVERSIONS', promotion_type: 'WEBSITE', optimization_goal: 'CONVERT', language: 'de' });
    expect(await f.provider.applyWrite(write, guard)).toEqual({ applied: true, resourceIds: ['4'] });
    expect(f.posts()).toEqual([
      ['creative/portfolio/create', { advertiser_id: '1', creative_portfolio_type: 'CTA', portfolio_content: cta.recommend_assets }],
      ['smart_plus/ad/create', { advertiser_id: '1', adgroup_id: '2', ad_name: 'Video', operation_status: 'DISABLE', creative_list: [{ creative_info: { ad_format: 'SINGLE_VIDEO', identity_type: 'TT_USER', identity_id: 'profile', video_info: { video_id: 'video1' }, image_info: [{ web_uri: 'cover1' }] } }], ad_text_list: [{ ad_text: 'Copy' }], landing_page_url_list: [{ landing_page_url: 'https://example.com/' }], ad_configuration: { call_to_action_id: '88' } }],
    ]);
  });
  it('limits the call to action to the requested text, or names the texts TikTok offers', async () => {
    const f = fixture(records);
    await f.provider.applyWrite(create(f, { ...video, call_to_action: 'SHOP_NOW' }), guard);
    expect(f.posts()[0]![1].portfolio_content).toEqual([{ asset_content: 'Shop now', asset_ids: ['203'] }]);
    await expect(f.provider.previewWrite(create(f, { ...video, call_to_action: 'BOOK_NOW' }), guard)).rejects.toThrow('choose one of "Learn more", "Shop now"');
  });
  // Texts as creative/cta/recommend returned them live on 2026-12-25, with the space after "Learn more".
  it.each([['LEARN_MORE', 'Learn more '], ['PREORDER_NOW', 'Pre-order now'], ['DOWNLOAD_NOW', 'Download']])('finds the text TikTok uses for %s', async (call_to_action, asset_content) => {
    const f = fixture({ ...records, 'creative/cta/recommend': { recommend_assets: ['Learn more ', 'Pre-order now', 'Download', 'Read more'].map((asset_content, index) => ({ asset_content, asset_ids: [String(index)] })) } }), write = create(f, { ...video, call_to_action });
    expect((await f.provider.previewWrite(write, guard)).changes.at(-1)).toBe(`+ call to action of "Video": "${asset_content.trim()}"`);
    await f.provider.applyWrite(write, guard);
    expect(f.posts()[0]![1].portfolio_content).toEqual([{ asset_content, asset_ids: [expect.any(String)] }]);
  });
  it('writes posts, carousels, forms, catalogs and custom identities the way Smart+ expects them', async () => {
    const bodyOf = async (creative: Row, changed: Record<string, unknown> = {}) => { const f = fixture({ ...records, ...changed }); await f.provider.applyWrite(create(f, creative), guard); return f.posts().at(-1)![1]; };
    const post = await bodyOf({ ad_name: 'Post', ad_format: 'SINGLE_VIDEO', identity_type: 'BC_AUTH_TT', identity_id: 'profile', identity_authorized_bc_id: '5', tiktok_item_id: '123' });
    expect(post.creative_list).toEqual([{ creative_info: { ad_format: 'SINGLE_VIDEO', identity_type: 'BC_AUTH_TT', identity_id: 'profile', identity_authorized_bc_id: '5', tiktok_item_id: '123' } }]);
    expect(post).not.toHaveProperty('ad_text_list');
    const { video_id: _video, ...images } = video;
    expect(await bodyOf({ ...images, ad_format: 'CAROUSEL_ADS', image_ids: ['a', 'b'], music_id: 'song' })).toMatchObject({ creative_list: [{ creative_info: { ad_format: 'CAROUSEL_ADS', image_info: [{ web_uri: 'a' }, { web_uri: 'b' }], music_info: { music_id: 'song' } } }] });
    expect(await bodyOf({ ...video, page_id: '66' })).toMatchObject({ page_list: [{ page_id: '66' }] });
    const catalog = { 'adgroup/get': { list: [{ ...group, catalog_id: '7' }] } };
    expect((await bodyOf(video, catalog)).ad_configuration).toEqual({ product_specific_type: 'ALL', catalog_creative_toggle: false, call_to_action_id: '88' });
    expect((await bodyOf({ ...video, product_set_id: '70' }, catalog)).ad_configuration).toEqual({ product_specific_type: 'PRODUCT_SET', product_set_id: '70', catalog_creative_toggle: false, call_to_action_id: '88' });
    const custom = await bodyOf({ ...video, identity_type: 'CUSTOMIZED_USER', call_to_action: 'LEARN_MORE' });
    expect(custom).toMatchObject({ call_to_action_list: [{ call_to_action: 'LEARN_MORE' }], ad_configuration: { identity_type: 'CUSTOMIZED_USER', identity_id: 'profile' } });
    expect(JSON.stringify(custom.creative_list)).not.toContain('identity');
  });
  it('warns about a profile that TikTok will refuse', async () => {
    const warnings = async (creative: Row, changed: Record<string, unknown> = {}) => { const f = fixture({ ...records, ...changed }); return (await f.provider.previewWrite(create(f, creative), guard)).changes.filter(change => change.startsWith('!')); };
    expect(await warnings(video)).toEqual([]);
    expect(await warnings(video, { 'identity/info': { identity_info: { display_name: 'Shop', available_status: 'IS_PRIVATE_ACCOUNT' } } })).toEqual([expect.stringContaining('"Shop" is private')]);
    const custom = { ...video, identity_type: 'CUSTOMIZED_USER', call_to_action: 'LEARN_MORE' }, onTikTok = { 'adgroup/get': { list: [{ ...group, placement_type: 'PLACEMENT_TYPE_AUTOMATIC', catalog_id: '7' }] } };
    expect(await warnings(custom, onTikTok)).toEqual([expect.stringContaining('no longer accepts a custom name')]);
  });
  it('refuses what Smart+ cannot run before anything is written', async () => {
    const f = fixture(records), preview = (creative: Row) => f.provider.previewWrite(create(f, creative), guard);
    const { video_id: _video, ...image } = video;
    await expect(preview({ ...image, ad_format: 'SINGLE_IMAGE' })).rejects.toThrow('no single-image ads');
    await expect(preview({ ...image, image_ids: undefined, tiktok_item_id: '123' })).rejects.toThrow('keeps the text and media of the post');
    await expect(preview({ ...video, product_set_id: '70' })).rejects.toThrow('needs an ad group with a catalog');
    expect((await preview({ ...video, display_name: 'Shop' })).coercions).toEqual([expect.stringContaining('display_name left out')]);
    expect(f.posts()).toEqual([]);
  });
  it('keeps the ads that were created when TikTok refuses a later one, and creates one call to action for all', async () => {
    const f = fixture({ ...records, 'smart_plus/ad/create': [{ smart_plus_ad_id: '4' }, refusal('Ad text is not allowed')] });
    expect(await f.provider.applyWrite(create(f, video, { ...video, ad_name: 'Second' }, { ...video, ad_name: 'Third' }), guard)).toEqual({ applied: true, resourceIds: ['4'], details: { stopped_at: { ad_name: 'Second', reason: expect.stringContaining('not allowed') } }, warnings: [expect.stringContaining('1 of 3 ads')] });
    expect(f.posts().map(([path]) => path)).toEqual(['creative/portfolio/create', 'smart_plus/ad/create', 'smart_plus/ad/create']);
    const none = fixture({ ...records, 'smart_plus/ad/create': refusal('Ad text is not allowed') });
    await expect(none.provider.applyWrite(create(none, video), guard)).rejects.toThrow('not allowed');
  });

  // ad/get lists a Smart+ ad once per creative, and with ad_ids_v2 only with its IDs and names.
  const detail = { smart_plus_ad_id: '4', advertiser_id: '1', adgroup_id: '2', campaign_id: '3', ad_name: 'Video', operation_status: 'DISABLE', ad_text_list: [{ ad_text: 'One' }], landing_page_url_list: [{ landing_page_url: 'https://example.com/' }], creative_list: [{ ad_material_id: '41', creative_info: { ad_format: 'SINGLE_VIDEO', identity_type: 'TT_USER', identity_id: 'profile', identity_authorized_bc_id: '0', video_info: { video_id: 'video1', file_name: '' }, image_info: [{ web_uri: 'cover1' }] } }] };
  const found = { advertiser_id: '1', campaign_id: '3', adgroup_id: '2', ad_id_v2: '4', ad_name: 'Video', campaign_automation_type: 'UPGRADED_SMART_PLUS' };
  const existing = (changes: Row = {}) => fixture({ 'adgroup/get': { list: [group] }, 'ad/get': { list: [found] }, 'smart_plus/ad/get': { list: [{ ...detail, ...changes }] }, 'smart_plus/ad/status/update': { smart_plus_ad_ids: ['4'], status: 'ENABLE' }, 'file/video/suggestcover': { list: [{ id: 'cover2' }] } });
  it('shows one card per ad whose actions use the ad ID instead of the creative IDs', async () => {
    const creativeRow = (ad_id: string) => ({ advertiser_id: '1', campaign_id: '3', adgroup_id: '2', ad_id, smart_plus_ad_id: '4', ad_name: 'Video', operation_status: 'ENABLE', campaign_automation_type: 'UPGRADED_SMART_PLUS_CREATIVE' });
    const manual = { ad_id: '8', advertiser_id: '1', adgroup_id: '9', ad_name: 'Manual', ad_text: 'Text', operation_status: 'ENABLE' };
    const f = fixture({ 'ad/get': { list: [creativeRow('41'), manual, creativeRow('42')] }, 'smart_plus/ad/get': { list: [detail] } }), tool = f.tools.find(tool => tool.name === 'tiktok_ads')!;
    const result = tool.output!.parse(await tool.handler(tool.input.parse({ account_id: '1' }) as never, {} as never)) as { creatives: Row[]; ads: Row[]; smart_plus_ads: Row[] };
    expect(result.creatives).toMatchObject([{ id: '8', descriptions: ['Text'] }, { id: '4', status: 'DISABLE', type: 'SINGLE_VIDEO', descriptions: ['One'], landing_urls: ['https://example.com/'], actions: [{ tool: 'tiktok_set_ad_status', arguments: { ad_ids: ['4'] } }, { tool: 'tiktok_update_ad', arguments: { ad_id: '4' }, fields: [{ key: 'ad_name' }, { key: 'ad_text', value: 'One' }] }] }]);
    expect(result.ads).toHaveLength(3);
    expect(result.smart_plus_ads).toEqual([detail]);
    expect(JSON.parse(f.query('smart_plus/ad/get').filtering!)).toEqual({ smart_plus_ad_ids: ['4'] });
  });
  it('pauses, deletes and edits an ad by its ID', async () => {
    const f = existing({ ad_text_list: [{ ad_text: 'One' }, { ad_text: 'Two' }] });
    expect(await f.provider.applyWrite(f.op('tiktok_set_ad_status', { ad_ids: ['4'], operation_status: 'ENABLE' }), guard)).toEqual({ applied: true, resourceIds: ['4'] });
    expect(JSON.parse(f.query('ad/get').filtering!)).toEqual({ ad_ids_v2: ['4'] });
    await f.provider.applyWrite(f.op('tiktok_delete_entity', { entity: 'ad', resource_id: '4' }, 'remove'), guard);
    const edit = f.op('tiktok_update_ad', { ad_group_id: '2', ad_id: '4', ad_name: 'New', ad_text: 'New text', landing_page_url: 'https://example.com/new' });
    expect((await f.provider.previewWrite(edit, guard)).changes.slice(1)).toEqual([expect.stringContaining('a new ad is safer'), '! The new text replaces all 2 texts of this ad.']);
    expect(await f.provider.applyWrite(edit, guard)).toEqual({ applied: true, resourceIds: ['4'] });
    expect(f.posts()).toEqual([
      ['smart_plus/ad/status/update', { advertiser_id: '1', smart_plus_ad_ids: ['4'], operation_status: 'ENABLE' }],
      ['smart_plus/ad/status/update', { advertiser_id: '1', smart_plus_ad_ids: ['4'], operation_status: 'DELETE' }],
      ['smart_plus/ad/update', { advertiser_id: '1', smart_plus_ad_id: '4', ad_name: 'New', ad_text_list: [{ ad_text: 'New text' }], landing_page_url_list: [{ landing_page_url: 'https://example.com/new' }] }],
    ]);
  });
  it('exchanges the media of an ad with one creative and refuses it for posts and several creatives', async () => {
    const f = existing(), edit = f.op('tiktok_update_ad', { ad_group_id: '2', ad_id: '4', video_id: 'video2' });
    await f.provider.applyWrite(edit, guard);
    expect(f.posts()).toEqual([['smart_plus/ad/update', { advertiser_id: '1', smart_plus_ad_id: '4', creative_list: [{ creative_info: { ad_format: 'SINGLE_VIDEO', identity_type: 'TT_USER', identity_id: 'profile', video_info: { video_id: 'video2' }, image_info: [{ web_uri: 'cover2' }] } }] }]]);
    const [creative] = detail.creative_list;
    await expect(existing({ creative_list: [creative, creative] }).provider.previewWrite(edit, guard)).rejects.toThrow('has 2 creatives');
    const post = existing({ creative_list: [{ creative_info: { ad_format: 'SINGLE_VIDEO', identity_type: 'TT_USER', identity_id: 'profile', tiktok_item_id: '123' } }], ad_text_list: [] });
    await expect(post.provider.previewWrite(edit, guard)).rejects.toThrow('uses a TikTok post');
    await expect(post.provider.previewWrite(f.op('tiktok_update_ad', { ad_group_id: '2', ad_id: '4', ad_text: 'New' }), guard)).rejects.toThrow('text of its TikTok post');
    await expect(fixture({}).provider.previewWrite(f.op('tiktok_set_ad_status', { ad_ids: ['41'], operation_status: 'ENABLE' }), guard)).rejects.toThrow('take the ad ID from tiktok_ads');
  });
  // /smart_plus/ad/update/ replaces the whole creative, and a carousel without material_name gets a new name. v1.3 reference read 2026-12-28.
  it('keeps the AI label, the smart thumbnail and the name of a carousel when the media changes', async () => {
    const identity = { identity_type: 'TT_USER', identity_id: 'profile' }, settings = { aigc_disclosure_type: 'SELF_DISCLOSURE', thumbnail_mode: 'AUTOMATIC', material_name: 'Summer' };
    const change = async (creative_info: Row, input: Row) => {
      const f = existing({ creative_list: [{ creative_info: { ...identity, ...creative_info } }] }), edit = f.op('tiktok_update_ad', { ad_group_id: '2', ad_id: '4', ...input }), { changes } = await f.provider.previewWrite(edit, guard);
      await f.provider.applyWrite(edit, guard);
      return { labelled: changes.some(line => line.includes('label for AI-generated content')), sent: (f.posts()[0]![1].creative_list as Array<{ creative_info: Row }>)[0]!.creative_info };
    };
    const video = { ad_format: 'SINGLE_VIDEO', video_info: { video_id: 'video1' }, image_info: [{ web_uri: 'cover1' }] }, carousel = { ad_format: 'CAROUSEL_ADS', image_info: [{ web_uri: 'a' }], music_info: { music_id: 'song' } };
    expect(await change({ ...video, ...settings }, { video_id: 'video2' })).toEqual({ labelled: true, sent: { ...identity, ad_format: 'SINGLE_VIDEO', video_info: { video_id: 'video2' }, image_info: [{ web_uri: 'cover2' }], aigc_disclosure_type: 'SELF_DISCLOSURE', thumbnail_mode: 'AUTOMATIC' } });
    expect(await change({ ...carousel, material_name: 'Summer', aigc_disclosure_type: 'NOT_DECLARED' }, { image_ids: ['b', 'c'] })).toEqual({ labelled: false, sent: { ...identity, ad_format: 'CAROUSEL_ADS', image_info: [{ web_uri: 'b' }, { web_uri: 'c' }], music_info: { music_id: 'song' }, material_name: 'Summer' } });
  });
  it('searches carousel music by keyword', async () => {
    const f = fixture({ 'file/music/get': { musics: [{ music_id: 'song' }] } }), tool = f.tools.find(tool => tool.name === 'tiktok_music')!;
    expect(await tool.handler(tool.input.parse({ account_id: '1', keyword: 'happy' }) as never, {} as never)).toEqual({ musics: [{ music_id: 'song' }] });
    expect(f.query('file/music/get')).toEqual({ advertiser_id: '1', music_scene: 'CAROUSEL_ADS', search_type: 'SEARCH_BY_KEYWORD', filtering: '{"keyword":"happy"}', page: '1', page_size: '50' });
  });
});
