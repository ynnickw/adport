import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { afterEach, describe, expect, it } from 'vitest';
import { RedditAdsClient, REDDIT_TOKEN_URL } from '../src/client.js';
import { RedditAdsProvider } from '../src/provider.js';

// Fields follow the create and read schemas of Reddit's v3 docs and its guides for standard and Max campaigns, read on 2026-12-26. Answers are simulated.
type Row = Record<string, any>;
const ACCOUNT = 'a2_test', dirs: string[] = [], STAMPS = { created_at: '2026-10-01T10:00:00Z', modified_at: '2026-10-01T10:00:00Z' };
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

const campaign = { id: 'c1', ad_account_id: ACCOUNT, name: 'Autumn', configured_status: 'ACTIVE', effective_status: 'ACTIVE', objective: 'CONVERSIONS', funding_instrument_id: 'f1', spend_cap: 900_000_000, is_campaign_budget_optimization: false, special_ad_categories: ['NONE'], goal_type: null, goal_value: null, start_time: null, end_time: null, ...STAMPS };
const group = {
  id: 'g1', ad_account_id: ACCOUNT, campaign_id: 'c1', campaign_objective_type: 'CONVERSIONS', name: 'Gardeners', type: 'MANUAL', configured_status: 'ACTIVE', effective_status: 'ACTIVE', bid_type: 'CPC', bid_strategy: 'MAXIMIZE_VOLUME', bid_value: 1_500_000, goal_type: 'DAILY_SPEND', goal_value: 20_000_000,
  optimization_goal: 'PURCHASE', conversion_pixel_id: ACCOUNT, view_through_conversion_type: 'SEVEN_DAY_CLICKS_ONE_DAY_VIEW', start_time: '2026-10-01T10:00:00Z', end_time: null, is_campaign_budget_optimization: false, ...STAMPS,
  targeting: { geolocations: ['US'], communities: ['gardening'], keywords: [], expand_targeting: null },
};
const ad = { id: 'd1', ad_account_id: ACCOUNT, ad_group_id: 'g1', campaign_id: 'c1', campaign_objective_type: 'CONVERSIONS', name: 'Spade', type: 'UNSPECIFIED', configured_status: 'PAUSED', effective_status: 'PAUSED', post_id: 't3_post', post_url: 'https://www.reddit.com/r/test', profile_id: 't2_brand', click_url: 'https://example.com/spade', click_url_query_parameters: [{ name: 'utm_source', value: 'reddit' }], event_trackers: [], preview_url: 'https://ads.reddit.com/preview', preview_expiry: '2026-10-02T10:00:00Z', ...STAMPS };

async function setup({ campaigns = [campaign], groups = [group], ads = [ad] }: { campaigns?: Row[]; groups?: Row[]; ads?: Row[] } = {}) {
  const writes: Array<{ path: string; body: Row }> = [], tables: Record<string, Row[]> = { campaigns, ad_groups: groups, ads };
  const client = new RedditAdsClient({ clientId: 'client', clientSecret: 'secret', refreshToken: 'refresh', userAgent: 'desktop:adport.test:v0.7 (by /u/adporttest)' }, async (raw, init = {}) => {
    if (String(raw) === REDDIT_TOKEN_URL) return Response.json({ access_token: 'access', expires_in: 3600 });
    const url = new URL(String(raw)), path = url.pathname.replace('/api/v3/', ''), [first, id] = path.split('/'), kind = path.split('/').at(-1)!;
    if (init.method === 'GET' && first! in tables) return Response.json({ data: tables[first!]!.find(row => row.id === id) });
    if (init.method === 'GET') return Response.json({ data: tables[kind]!.filter(row => (url.searchParams.get('campaign_id') ?? row.campaign_id) === row.campaign_id && (url.searchParams.get('ad_group_id') ?? row.ad_group_id) === row.ad_group_id), pagination: {} });
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body)); writes.push({ path, body });
    return Response.json({ data: { ...body.data, id: `new-${kind}-${writes.length}`, ad_account_id: ACCOUNT } });
  });
  const dir = await mkdtemp(join(tmpdir(), 'adport-copies-')); dirs.push(dir);
  const engine = new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit'))), provider = new RedditAdsProvider(client);
  const runtime = await createContext({ engine, providerModules: [{ provider, tools: [] }] });
  const preview = (tool: string, input: Row) => runtime.registry.call(tool, { provider: 'reddit', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>;
  return { writes, preview, async copy(tool: string, input: Row): Promise<Row> { const first = await preview(tool, input); expect(writes).toEqual([]); return { notices: first.preview.review.notices as string[], fields: first.preview.review.fields as Row[], ...(await preview(tool, { ...input, pending_operation_id: first.pending_operation_id })) as Row }; } };
}

describe('Reddit copies', () => {
  it('copies a campaign with its ad groups and ads', async () => {
    const own = await setup({ groups: [group, { ...group, id: 'g2', configured_status: 'ARCHIVED' }], ads: [ad, { ...ad, id: 'd2', configured_status: 'DELETED' }] });
    const before = Date.now(), result = await own.copy('campaign_duplicate', { campaign_id: 'c1', name: 'Autumn 2' });
    const soon = own.writes[1]!.body.data.start_time;
    expect(own.writes).toEqual([
      { path: `ad_accounts/${ACCOUNT}/campaigns`, body: { data: { name: 'Autumn 2', configured_status: 'PAUSED', objective: 'CONVERSIONS', funding_instrument_id: 'f1', spend_cap: 900_000_000, is_campaign_budget_optimization: false } } },
      { path: `ad_accounts/${ACCOUNT}/ad_groups`, body: { data: {
        name: 'Gardeners', configured_status: 'ACTIVE', campaign_id: 'new-campaigns-1', type: 'MANUAL', bid_type: 'CPC', bid_strategy: 'MAXIMIZE_VOLUME', bid_value: 1_500_000, goal_type: 'DAILY_SPEND', goal_value: 20_000_000,
        optimization_goal: 'PURCHASE', conversion_pixel_id: ACCOUNT, view_through_conversion_type: 'SEVEN_DAY_CLICKS_ONE_DAY_VIEW', targeting: { geolocations: ['US'], communities: ['gardening'], expand_targeting: false }, start_time: soon, end_time: null,
      } } },
      { path: `ad_accounts/${ACCOUNT}/ads`, body: { data: { name: 'Spade', configured_status: 'PAUSED', ad_group_id: 'new-ad_groups-2', type: 'UNSPECIFIED', post_id: 't3_post', profile_id: 't2_brand', click_url: 'https://example.com/spade', click_url_query_parameters: [{ name: 'utm_source', value: 'reddit' }] } } },
    ]);
    expect(Date.parse(soon)).toBeGreaterThanOrEqual(before + 5 * 60_000);
    expect(result.result.resourceIds).toEqual(['new-campaigns-1', 'new-ad_groups-2', 'new-ads-3']);
    expect(result.fields).toEqual(expect.arrayContaining([expect.objectContaining({ after: 900_000_000 }), expect.objectContaining({ after: 20_000_000 }), expect.objectContaining({ after: 1_500_000 })]));
    expect(result.notices.join(' ')).not.toContain('does not know');
  });

  it('leaves budget and bid with a campaign that holds the budget', async () => {
    const own = await setup({
      campaigns: [{ ...campaign, is_campaign_budget_optimization: true, goal_type: 'DAILY_SPEND', goal_value: 50_000_000, bid_strategy: 'MAXIMIZE_VOLUME', bid_type: 'CPC', start_time: '2026-10-01T10:00:00Z', special_ad_categories: ['HOUSING'] }],
      groups: [{ ...group, is_campaign_budget_optimization: true, new_setting: 'x', skadnetwork_metadata: { id: 1 } }],
    }), result = await own.copy('campaign_duplicate', { campaign_id: 'c1', name: 'Budget', include: 'ad_groups', start_time: '2099-01-01T00:00:00Z', end_time: '2099-02-01T00:00:00Z' });
    expect(own.writes.map(write => write.body.data)).toMatchObject([
      { goal_type: 'DAILY_SPEND', goal_value: 50_000_000, is_campaign_budget_optimization: true, start_time: '2099-01-01T00:00:00.000Z', end_time: '2099-02-01T00:00:00Z' },
      { bid_type: 'CPC', bid_strategy: null, bid_value: null, goal_type: null, goal_value: null, start_time: '2099-01-01T00:00:00.000Z', end_time: '2099-02-01T00:00:00Z' },
    ]);
    expect(own.writes[0]!.body.data).not.toHaveProperty('special_ad_categories');
    expect(result.notices.join(' ')).toMatch(/special ad category HOUSING.*SKAdNetwork.*does not copy them: new_setting/);
  });

  it('copies Max campaigns with the fields they take', async () => {
    const own = await setup({
      campaigns: [{ ...campaign, type: 'AUTOMATED', is_campaign_budget_optimization: true, special_ad_categories: ['EMPLOYMENT'], goal_type: 'DAILY_SPEND', goal_value: 50_000_000, start_time: '2099-01-01T00:00:00Z' }],
      groups: [{ ...group, type: 'AUTOMATED', targeting: { geolocations: ['US'], locations: ['FEED'] } }],
      ads: [{ ...ad, type: 'DYNAMIC_CREATIVE_AD_TEMPLATE', post_id: null, click_url: null, asset_identifiers: { images: ['a1'] }, destination: { url: 'https://example.com' } }],
    });
    await own.copy('campaign_duplicate', { campaign_id: 'c1', name: 'Max' });
    const [top, middle, bottom] = own.writes.map(write => write.body.data);
    expect(top).toMatchObject({ type: 'AUTOMATED', special_ad_categories: ['EMPLOYMENT'], goal_value: 50_000_000, start_time: '2099-01-01T00:00:00.000Z' });
    expect(middle).toMatchObject({ type: 'AUTOMATED', targeting: { geolocations: ['US'] }, start_time: '2099-01-01T00:00:00.000Z' });
    expect(middle).not.toHaveProperty('bid_strategy'); expect(middle.targeting).not.toHaveProperty('locations');
    expect(bottom).toMatchObject({ type: 'DYNAMIC_CREATIVE_AD_TEMPLATE', asset_identifiers: { images: ['a1'] }, destination: { url: 'https://example.com' } });
    await expect((await setup({ campaigns: [campaign, { ...campaign, id: 'c2', type: 'AUTOMATED' }], groups: [group] })).preview('ad_group_duplicate', { ad_group_id: 'g1', to_campaign_id: 'c2' })).rejects.toThrow('Max campaigns and standard campaigns');
  });

  it('copies an ad group or an ad to another place', async () => {
    const other = { ...campaign, id: 'c2', name: 'Winter' }, own = await setup({ campaigns: [campaign, other] });
    await own.copy('ad_group_duplicate', { ad_group_id: 'g1', to_campaign_id: 'c2', include: 'nothing' });
    expect(own.writes).toMatchObject([{ body: { data: { name: 'Gardeners - Copy', campaign_id: 'c2', configured_status: 'PAUSED' } } }]);
    const single = await setup({ ads: [{ ...ad, configured_status: 'ACTIVE' }] });
    await single.copy('ad_duplicate', { ad_id: 'd1' });
    expect(single.writes).toMatchObject([{ body: { data: { name: 'Spade - Copy', ad_group_id: 'g1', configured_status: 'PAUSED' } } }]);
    expect(single.writes[0]!.body.data).not.toHaveProperty('start_time');
    await expect((await setup({ campaigns: [campaign, { ...other, objective: 'IMPRESSIONS' }] })).preview('ad_group_duplicate', { ad_group_id: 'g1', to_campaign_id: 'c2' })).rejects.toThrow('has the objective IMPRESSIONS');
    await expect((await setup({ campaigns: [campaign, { ...other, is_campaign_budget_optimization: true }] })).preview('ad_group_duplicate', { ad_group_id: 'g1', to_campaign_id: 'c2' })).rejects.toThrow('holds the budget itself');
  });

  it('refuses other accounts and archived sources', async () => {
    await expect((await setup({ campaigns: [{ ...campaign, ad_account_id: 'a2_other' }] })).preview('campaign_duplicate', { campaign_id: 'c1', name: 'X' })).rejects.toThrow();
    await expect((await setup({ campaigns: [{ ...campaign, configured_status: 'ARCHIVED' }] })).preview('campaign_duplicate', { campaign_id: 'c1', name: 'X' })).rejects.toThrow('is archived and cannot be copied');
    await expect((await setup({ ads: [{ ...ad, configured_status: 'DELETED' }] })).preview('ad_duplicate', { ad_id: 'd1' })).rejects.toThrow('is deleted and cannot be copied');
  });

  it('refuses names and dates in the preview', async () => {
    const refuse = async (options: Parameters<typeof setup>[0], input: Row, message: string) => { const own = await setup(options); await expect(own.preview('campaign_duplicate', { campaign_id: 'c1', name: 'Autumn 2', ...input })).rejects.toThrow(message); expect(own.writes).toEqual([]); };
    await refuse({}, { name: 'Au' }, 'a name of 3 to 500 characters');
    await refuse({ ads: [{ ...ad, name: 'Two\nlines' }] }, {}, 'This ad name does not fit');
    await refuse({ groups: [{ ...group, goal_type: 'LIFETIME_SPEND' }] }, {}, 'ad group "Gardeners" has a lifetime budget and needs an end');
    await refuse({ campaigns: [{ ...campaign, is_campaign_budget_optimization: true, goal_type: 'LIFETIME_SPEND', goal_value: 50_000_000, end_time: '2099-02-01T00:00:00Z' }] }, { end_time: null }, 'campaign "Autumn" has a lifetime budget and needs an end');
    await refuse({}, { end_time: new Date(Date.now() + 60_000).toISOString() }, 'would end before it can start');
  });
});
