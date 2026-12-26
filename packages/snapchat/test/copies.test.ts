import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { afterEach, describe, expect, it } from 'vitest';
import { SnapchatAdsClient, SNAPCHAT_TOKEN_URL } from '../src/client.js';
import { SnapchatAdsProvider } from '../src/provider.js';

// Fields and answers follow the examples of Snap's pages Campaigns, Ad Squads, Ads, Ad Squad Ui Render Data and Targeting, read on 2026-12-26.
type Row = Record<string, any>;
const ACCOUNT = 'a1', dirs: string[] = [], STAMPS = { created_at: '2026-10-01T10:00:00.000Z', updated_at: '2026-10-01T10:00:00.000Z', creation_state: 'PUBLISHED', delivery_status: ['VALID'] };
const SINGULAR: Row = { campaigns: 'campaign', adsquads: 'adsquad', ads: 'ad', ad_squad_ui_render_data: 'ad_squad_ui_render_data', targeting_specs: 'targeting_spec' };
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

const campaign = { id: 'c1', ad_account_id: ACCOUNT, name: 'Autumn', status: 'ACTIVE', objective: 'WEB_CONVERSION', objective_v2_properties: { objective_v2_type: 'SALES' }, buy_model: 'AUCTION', pacing_level: 'AD_SQUAD', lifetime_spend_cap_micro: 900_000_000, start_time: '2026-10-01T10:00:00.000Z', effective_status: 'ACTIVE', ...STAMPS };
const squad = {
  id: 's1', campaign_id: 'c1', name: 'Gardeners', status: 'ACTIVE', type: 'SNAP_ADS', targeting: { regulated_content: false, geos: [{ country_code: 'us' }], demographics: [{ min_age: '18' }] }, targeting_reach_status: 'VALID', placement_v2: { config: 'AUTOMATIC' }, billing_event: 'IMPRESSION',
  bid_micro: 2_000_000, auto_bid: false, target_bid: false, bid_strategy: 'LOWEST_COST_WITH_MAX_BID', daily_budget_micro: 50_000_000, delivery_constraint: 'DAILY_BUDGET', pacing_type: 'STANDARD', optimization_goal: 'PIXEL_PURCHASE', conversion_window: 'SWIPE_7DAY', pixel_id: 'p1', start_time: '2026-10-01T10:00:00.000Z',
  skadnetwork_properties: { status: 'NEVER_ENROLLED' }, ...STAMPS,
};
const ad = { id: 'd1', ad_squad_id: 's1', creative_id: 'r1', name: 'Spade', status: 'PAUSED', type: 'REMOTE_WEBPAGE', render_type: 'STATIC', review_status: 'APPROVED', third_party_paid_impression_tracking_urls: [{ tracking_url: 'https://ad.doubleclick.net/x', expandedTrackingUrl: 'https://ad.doubleclick.net/x?1' }], ...STAMPS };

async function setup({ campaigns = [campaign], adsquads = [squad], ads = [ad], places = [], specs = [], fail }: { campaigns?: Row[]; adsquads?: Row[]; ads?: Row[]; places?: Row[]; specs?: Row[]; fail?: string } = {}) {
  const writes: Array<{ path: string; body: Row }> = [], tables: Record<string, Row[]> = { campaigns, adsquads, ads, ad_squad_ui_render_data: places, targeting_specs: specs };
  const answer = (plural: string, rows: Row[]) => Response.json({ request_status: 'SUCCESS', paging: {}, [plural]: rows.map(row => ({ sub_request_status: 'SUCCESS', [SINGULAR[plural]]: row })) });
  const client = new SnapchatAdsClient({ clientId: 'client', clientSecret: 'secret', refreshToken: 'refresh' }, async (raw, init = {}) => {
    if (String(raw) === SNAPCHAT_TOKEN_URL) return Response.json({ access_token: 'access', expires_in: 3600 });
    const path = new URL(String(raw)).pathname.replace('/v1/', ''), [first, id, below] = path.split('/') as [string, string, string?], plural = below ?? first;
    if (init.method === 'GET') return answer(plural, tables[plural]!.filter(row => !below ? row.id === id : first === 'campaigns' ? row.campaign_id === id : first === 'adsquads' && below === 'ads' ? row.ad_squad_id === id : true));
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body)); writes.push({ path, body });
    if (plural === fail) return Response.json({ request_status: 'ERROR', display_message: 'No' }, { status: 400 });
    return answer(plural, [{ ...body[plural][0], id: `new-${plural}-${writes.length}` }]);
  });
  const dir = await mkdtemp(join(tmpdir(), 'adport-copies-')); dirs.push(dir);
  const engine = new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit'))), provider = new SnapchatAdsProvider(client);
  const runtime = await createContext({ engine, providerModules: [{ provider, tools: [] }] });
  const preview = (tool: string, input: Row) => runtime.registry.call(tool, { provider: 'snapchat', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>;
  return { writes, preview, async copy(tool: string, input: Row): Promise<Row> { const first = await preview(tool, input); expect(writes).toEqual([]); return { notices: first.preview.review.notices as string[], fields: first.preview.review.fields as Row[], ...(await preview(tool, { ...input, pending_operation_id: first.pending_operation_id })) as Row }; } };
}

describe('Snapchat copies', () => {
  it('copies a campaign with its ad squads and ads', async () => {
    const own = await setup({ adsquads: [squad, { ...squad, id: 's2', deleted: true }], places: [{ ad_squad_id: 's1', conversion_location: 'WEB' }] }), before = Date.now();
    const result = await own.copy('campaign_duplicate', { campaign_id: 'c1', name: 'Autumn 2' }), start = own.writes[0]!.body.campaigns[0].start_time, squadStart = own.writes[1]!.body.adsquads[0].start_time;
    expect(own.writes).toEqual([
      { path: `adaccounts/${ACCOUNT}/campaigns`, body: { campaigns: [{ name: 'Autumn 2', status: 'PAUSED', ad_account_id: ACCOUNT, objective: 'WEB_CONVERSION', objective_v2_properties: { objective_v2_type: 'SALES' }, buy_model: 'AUCTION', pacing_level: 'AD_SQUAD', lifetime_spend_cap_micro: 900_000_000, start_time: start }] } },
      { path: 'campaigns/new-campaigns-1/adsquads', body: { adsquads: [{
        name: 'Gardeners', status: 'ACTIVE', campaign_id: 'new-campaigns-1', type: 'SNAP_ADS', targeting: squad.targeting, placement_v2: { config: 'AUTOMATIC' }, billing_event: 'IMPRESSION', bid_micro: 2_000_000, bid_strategy: 'LOWEST_COST_WITH_MAX_BID',
        daily_budget_micro: 50_000_000, delivery_constraint: 'DAILY_BUDGET', pacing_type: 'STANDARD', optimization_goal: 'PIXEL_PURCHASE', conversion_window: 'SWIPE_7DAY', pixel_id: 'p1', start_time: squadStart,
      }] } },
      { path: 'adsquads/new-adsquads-2/ad_squad_ui_render_data', body: { ad_squad_ui_render_data: [{ conversion_location: 'WEB' }] } },
      { path: 'adsquads/new-adsquads-2/ads', body: { ads: [{ name: 'Spade', status: 'PAUSED', ad_squad_id: 'new-adsquads-2', creative_id: 'r1', type: 'REMOTE_WEBPAGE', third_party_paid_impression_tracking_urls: ['https://ad.doubleclick.net/x'] }] } },
    ]);
    expect(Date.parse(start)).toBeGreaterThanOrEqual(before + 5 * 60_000);
    expect(result.result.resourceIds).toEqual(['new-campaigns-1', 'new-adsquads-2', 'new-ads-4']);
    expect(result.fields).toEqual(expect.arrayContaining([expect.objectContaining({ after: 900_000_000 }), expect.objectContaining({ after: 50_000_000 }), expect.objectContaining({ after: 2_000_000 })]));
    expect(result.notices.join(' ')).not.toContain('does not know');
  });

  it('leaves the budget with Smart Budgets and takes over the dates that were asked for', async () => {
    const shared = { ...campaign, pacing_level: 'CAMPAIGN', daily_budget_micro: 80_000_000, shared_properties: { shared_optimization_goal: 'PIXEL_PURCHASE', shared_ad_squad_bid_strategy: 'AUTO_BID' } }, own = await setup({
      campaigns: [shared, { ...campaign, id: 'c2' }],
      adsquads: [{ ...squad, bid_strategy: 'AUTO_BID', bid_micro: 0, campaign_budget_optimization_properties: { daily_max_spend_micro: 9_000_000 }, skadnetwork_properties: { status: 'ENROLLED', ecid_enrollment_status: 'ATTACHED', enable_skoverlay: true }, new_setting: 'x' }],
    }), result = await own.copy('campaign_duplicate', { campaign_id: 'c1', name: 'Smart', include: 'ad_groups', start_time: '2099-01-01T00:00:00Z', end_time: '2099-02-01T00:00:00Z' });
    expect(own.writes[0]!.body.campaigns[0]).toMatchObject({ pacing_level: 'CAMPAIGN', daily_budget_micro: 80_000_000, shared_properties: shared.shared_properties, start_time: '2099-01-01T00:00:00Z', end_time: '2099-02-01T00:00:00Z' });
    const copied = own.writes[1]!.body.adsquads[0];
    expect(copied).toMatchObject({ bid_strategy: 'AUTO_BID', campaign_budget_optimization_properties: { daily_max_spend_micro: 9_000_000 }, skadnetwork_properties: { enroll_action: 'OPT_IN', enable_skoverlay: true }, start_time: '2099-01-01T00:00:00Z', end_time: '2099-02-01T00:00:00Z' });
    for (const key of ['daily_budget_micro', 'delivery_constraint', 'bid_micro', 'auto_bid', 'new_setting']) expect(copied).not.toHaveProperty(key);
    expect(result.notices.join(' ')).toMatch(/free Apple campaign ID.*does not copy them: new_setting/);
    await expect(own.preview('ad_group_duplicate', { ad_group_id: 's1', to_campaign_id: 'c2' })).rejects.toThrow('uses Smart Budgets');
  });

  it('puts long location lists back into the ad squad', async () => {
    const geos = Array.from({ length: 600 }, (_, index) => ({ country_code: 'us', postal_code: [String(10_000 + index)], operation: 'INCLUDE' }));
    const own = await setup({ adsquads: [{ ...squad, targeting: { regulated_content: false, separated_types: ['GEO'] } }], specs: [{ id: 't1', container_kind: 'AdSquads', container_id: 's1', type: 'GEO', geos }] });
    await own.copy('ad_group_duplicate', { ad_group_id: 's1', include: 'nothing' });
    expect(own.writes).toMatchObject([{ path: 'campaigns/c1/adsquads', body: { adsquads: [{ name: 'Gardeners - Copy', status: 'PAUSED' }] } }]);
    expect(own.writes[0]!.body.adsquads[0].targeting).toEqual({ regulated_content: false, geos });
  });

  it('copies an ad into another ad squad of the same kind', async () => {
    const own = await setup({ adsquads: [squad, { ...squad, id: 's2', name: 'Cooks' }, { ...squad, id: 's3', type: 'LENS' }, { ...squad, id: 's4', product_properties: { product_set_id: 'x', catalog_vertical: 'COMMERCE' } }] });
    await expect(own.preview('ad_duplicate', { ad_id: 'd1', to_ad_group_id: 's3' })).rejects.toThrow('is for LENS');
    await expect(own.preview('ad_duplicate', { ad_id: 'd1', to_ad_group_id: 's4' })).rejects.toThrow('does not mix product ads');
    await own.copy('ad_duplicate', { ad_id: 'd1', to_ad_group_id: 's2' });
    expect(own.writes).toMatchObject([{ path: 'adsquads/s2/ads', body: { ads: [{ name: 'Spade - Copy', status: 'PAUSED', ad_squad_id: 's2', creative_id: 'r1' }] } }]);
    expect(own.writes[0]!.body.ads[0]).not.toHaveProperty('start_time');
  });

  it('names the new ad squad when its conversion location is missing', async () => {
    const own = await setup({ places: [{ ad_squad_id: 's1', conversion_location: 'APP' }], fail: 'ad_squad_ui_render_data' });
    await expect(own.copy('ad_group_duplicate', { ad_group_id: 's1' })).rejects.toThrow('created ad squad new-adsquads-1 without its conversion location APP');
  });

  it('refuses what it cannot create, other accounts and deleted sources', async () => {
    const refuse = async (options: Parameters<typeof setup>[0], message?: string) => { const own = await setup(options); await expect(own.preview('campaign_duplicate', { campaign_id: 'c1', name: 'X' })).rejects.toThrow(message); expect(own.writes).toEqual([]); };
    await refuse({ campaigns: [{ ...campaign, ad_account_id: 'other' }] }, 'ownership mismatch');
    await refuse({ campaigns: [{ ...campaign, deleted: true }] }, 'is deleted and cannot be copied');
    await refuse({ campaigns: [{ ...campaign, buy_model: 'RESERVED', reserved_type: 'REACH_AND_FREQUENCY' }] }, 'Reach & Frequency campaign');
    await refuse({ campaigns: [{ ...campaign, objective: 'PROMOTE_PLACES' }] }, 'does not create campaigns with the objective PROMOTE_PLACES');
    await refuse({ adsquads: [{ ...squad, bid_strategy: 'MIN_ROAS' }] }, 'MIN_ROAS');
  });

  it('refuses names and dates in the preview', async () => {
    const refuse = async (options: Parameters<typeof setup>[0], input: Row, message: string) => { const own = await setup(options); await expect(own.preview('campaign_duplicate', { campaign_id: 'c1', name: 'Autumn 2', ...input })).rejects.toThrow(message); expect(own.writes).toEqual([]); };
    await refuse({ ads: [{ ...ad, name: 'x'.repeat(376) }] }, {}, 'a name of up to 375 characters');
    await refuse({ adsquads: [{ ...squad, name: 'Two\nlines' }] }, {}, 'This ad squad name does not fit');
    await refuse({ adsquads: [{ ...squad, daily_budget_micro: undefined, lifetime_budget_micro: 90_000_000, end_time: '2099-02-01T00:00:00.000Z' }] }, { end_time: null }, 'ad squad "Gardeners" has a lifetime budget and needs an end');
    await refuse({ campaigns: [{ ...campaign, pacing_level: 'CAMPAIGN' }] }, {}, 'ad squad "Gardeners" has a lifetime budget and needs an end');
    await refuse({}, { end_time: new Date(Date.now() + 60_000).toISOString() }, 'would end before it can start');
  });
});
