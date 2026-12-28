import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { SpotifyAdsClient, SPOTIFY_TOKEN_URL } from '../src/client.js';
import { SpotifyAdsProvider } from '../src/provider.js';
import { spotifyTools } from '../src/tools.js';

const dirs: string[] = [];
// Shapes from Spotify's v3 OpenAPI file (CampaignResponse, AdSetResponse, AdResponse and their create requests), read on 2026-12-26.
type Row = Record<string, unknown>;
const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ACCOUNT = uuid(1), CAMPAIGN = uuid(2), GROUP = uuid(3), AD = uuid(4), ASSET = uuid(5), LOGO = uuid(6), OTHER = uuid(7);
const NEW = { campaigns: uuid(12), ad_sets: uuid(13), ads: uuid(14) } as const;
const campaign = { id: CAMPAIGN, name: 'Summer', status: 'ACTIVE', purchase_order: 'PO-1', objective: 'REACH', delivery_goal_group: 'AWARENESS', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' };
const group = {
  id: GROUP, campaign_id: CAMPAIGN, name: 'Germany', status: 'ACTIVE', delivery: 'ON', start_time: '2026-01-23T04:56:07Z', end_time: '2027-02-26T04:56:07Z', category: 'ADV_1_1', cost_model: 'CPM', asset_format: 'AUDIO', budget: { micro_amount: 25_000_000, type: 'DAILY', currency: 'EUR' },
  bid_strategy: 'MAX_BID', bid_micro_amount: 10_000_000, pacing: 'PACING_EVEN', delivery_goal: 'REACH', frequency_caps: [{ frequency_unit: 'DAY', frequency_period: 1, max_impressions: 2 }], is_paused: false, reject_reason: '',
  targets: { placements: ['MUSIC'], platforms: ['IOS'], geo_targets: { country_code: 'DE', city_ids: [], region_ids: ['5101760'] }, genre_ids: ['rock'], artist_ids: [] }, created_at: '2026-01-01T00:00:00Z',
};
const ad = {
  id: AD, ad_set_id: GROUP, name: 'Spot', status: 'APPROVED', delivery: 'OFF', advertiser_name: 'Acme', tagline: 'Run', assets: { asset_id: ASSET, companion_asset_id: LOGO, logo_asset_id: LOGO, canvas_asset_id: null }, ad_preview_url: 'https://adsmanager.spotify.com/x',
  call_to_action: { key: 'SHOP_NOW', text: 'Shop now', language: 'ENGLISH', clickthrough_url: 'https://acme.com' }, third_party_tracking: [], start_time: null, end_time: null, created_at: '2026-01-01T00:00:00Z',
};
const list = (key: string, rows: Row[]) => ({ paging: { page_size: 50, total_results: rows.length, offset: 0, current_page: 1 }, [key]: rows });

async function setup(change: { campaign?: Row; group?: Row; ad?: Row; other?: Row; created?: Row; pause?: Row } = {}) {
  const writes: Array<[string, string, Row]> = [], own = { ...group, ...change.group }, spot = { ...ad, ...change.ad };
  const fetchImpl = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    if (String(input) === SPOTIFY_TOKEN_URL) return Response.json({ access_token: 'access', expires_in: 3600 });
    const url = new URL(String(input)), route = url.pathname.replace(`/ads/v3/ad_accounts/${ACCOUNT}/`, ''), body = init.body ? JSON.parse(String(init.body)) as Row : {};
    if (init.method !== 'GET') {
      writes.push([init.method!, route, body]);
      if (init.method === 'PATCH') return Response.json({ ...campaign, id: NEW.campaigns, ...body, ...change.pause });
      return Response.json({ id: NEW[route as keyof typeof NEW], ...(route === 'campaigns' ? { status: 'ACTIVE' } : {}), ...body, ...change.created }, { status: route === 'campaigns' ? 200 : 201 });
    }
    if (route === 'campaigns') return Response.json(list('campaigns', [campaign, { ...campaign, id: OTHER }]));
    if (route === 'ad_sets') { expect(url.searchParams.get('campaign_ids')).toBe(CAMPAIGN); return Response.json(list('ad_sets', [own, { ...group, id: uuid(20), status: 'ARCHIVED' }])); }
    if (route === 'ads') { expect(url.searchParams.get('ad_set_ids')).toBe(GROUP); return Response.json(list('ads', [spot])); }
    if (route === `campaigns/${CAMPAIGN}`) return Response.json({ ...campaign, ...change.campaign });
    if (route === `campaigns/${OTHER}`) return Response.json({ ...campaign, id: OTHER, name: 'Traffic', objective: 'CLICKS' });
    if (route === `ad_sets/${GROUP}`) return Response.json(own);
    if (route === `ad_sets/${OTHER}`) return Response.json({ ...group, id: OTHER, name: 'Clips', ...change.other });
    if (route === `ads/${AD}`) return Response.json(spot);
    return Response.json({ messages: ['not found'] }, { status: 404 });
  }) as unknown as typeof fetch;
  const provider = new SpotifyAdsProvider(new SpotifyAdsClient({ clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh' }, fetchImpl)), dir = await mkdtemp(path.join(tmpdir(), 'adport-spotify-copies-'));
  dirs.push(dir);
  const runtime = await createContext({ engine: new PolicyEngine(DEFAULT_POLICY, new PendingStore(path.join(dir, 'pending')), new AuditLog(path.join(dir, 'audit'))), providerModules: [{ provider, tools: spotifyTools(provider) }] });
  const call = (tool: string, input: Row) => runtime.registry.call(tool, { provider: 'spotify', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row & { preview: { budgetDeltas: Row[]; review: { notices: string[] } }; result: { resourceIds: string[]; warnings?: string[] } }>;
  return { call, writes, run: async (tool: string, input: Row) => call(tool, { ...input, pending_operation_id: (await call(tool, input)).pending_operation_id }) };
}

const createdGroup = {
  category: 'ADV_1_1', budget: { micro_amount: 25_000_000, type: 'DAILY' }, bid_strategy: 'MAX_BID', bid_micro_amount: 10_000_000, pacing: 'PACING_EVEN', frequency_caps: group.frequency_caps, asset_format: 'AUDIO', delivery_goal: 'REACH',
  targets: { placements: ['MUSIC'], platforms: ['IOS'], genre_ids: ['rock'], geo_targets: { country_code: 'DE', region_ids: ['5101760'] } }, start_time: '2026-12-26T10:05:00Z', end_time: '2027-02-26T04:56:07Z',
};
const createdAd = { advertiser_name: 'Acme', tagline: 'Run', assets: { asset_id: ASSET, companion_asset_id: LOGO, logo_asset_id: LOGO }, call_to_action: { key: 'SHOP_NOW', language: 'ENGLISH', clickthrough_url: 'https://acme.com' } };
const copy = { campaign_id: CAMPAIGN, name: 'Copy' };

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T10:00:00Z') }); });
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('copies on Spotify', () => {
  it('shows a campaign copy first and sends nothing', async () => {
    const own = await setup(), { preview } = await own.call('campaign_duplicate', copy);
    expect(own.writes).toEqual([]);
    expect(preview.budgetDeltas).toEqual([{ target: 'copied ad set "Germany" daily budget', kind: 'daily', toMicros: 25_000_000, currency: 'EUR' }, { target: 'copied ad set "Germany" bid', kind: 'bid', toMicros: 10_000_000, currency: 'EUR' }]);
    expect(preview.review.notices).toEqual(expect.arrayContaining([expect.stringContaining('creates this one empty and pauses it')]));
  });

  it('pauses the empty campaign before it adds ad sets and ads', async () => {
    const own = await setup(), { result } = await own.run('campaign_duplicate', copy);
    expect(own.writes).toEqual([
      ['POST', 'campaigns', { name: 'Copy', purchase_order: 'PO-1', objective: 'REACH', delivery_goal_group: 'AWARENESS' }],
      ['PATCH', `campaigns/${NEW.campaigns}`, { status: 'PAUSED' }],
      ['POST', 'ad_sets', { ...createdGroup, name: 'Germany', campaign_id: NEW.campaigns, delivery: 'ON' }],
      ['POST', 'ads', { ...createdAd, name: 'Spot', ad_set_id: NEW.ad_sets, delivery: 'OFF' }],
    ]);
    expect(result.resourceIds).toEqual([NEW.campaigns, NEW.ad_sets, NEW.ads]);
    expect(result.warnings).toBeUndefined();
  });

  it('adds nothing when the pause is not confirmed', async () => {
    const own = await setup({ pause: { status: 'ACTIVE' } });
    await expect(own.run('campaign_duplicate', copy)).rejects.toThrow(`Spotify created campaign ${NEW.campaigns}, but did not confirm that it is paused`);
    expect(own.writes).toHaveLength(2);
  });

  it('copies one ad set and one ad with delivery off', async () => {
    const own = await setup();
    await own.run('ad_group_duplicate', { ad_group_id: GROUP, start_time: '2027-01-05T08:00:00Z', end_time: null });
    await own.run('ad_duplicate', { ad_id: AD });
    const { end_time: _end, ...open } = createdGroup;
    expect(own.writes).toEqual([
      ['POST', 'ad_sets', { ...open, name: 'Germany - Copy', campaign_id: CAMPAIGN, delivery: 'OFF', start_time: '2027-01-05T08:00:00Z' }],
      ['POST', 'ads', { ...createdAd, name: 'Spot', ad_set_id: NEW.ad_sets, delivery: 'OFF' }],
      ['POST', 'ads', { ...createdAd, name: 'Spot - Copy', ad_set_id: GROUP, delivery: 'OFF' }],
    ]);
  });

  it('takes a new end date for a total budget without one', async () => {
    const own = await setup({ group: { budget: { micro_amount: 5, type: 'LIFETIME' }, end_time: null } });
    await own.run('ad_group_duplicate', { ad_group_id: GROUP, include: 'nothing', end_time: '2027-03-01T00:00:00Z' });
    expect(own.writes).toMatchObject([['POST', 'ad_sets', { budget: { type: 'LIFETIME' }, end_time: '2027-03-01T00:00:00Z' }]]);
  });

  it('checks the new parent', async () => {
    const { preview } = await (await setup()).call('ad_group_duplicate', { ad_group_id: GROUP, to_campaign_id: OTHER });
    expect(preview.review.notices.join()).toContain('Campaign "Traffic" has another goal');
    await expect((await setup({ other: { asset_format: 'VIDEO' } })).call('ad_duplicate', { ad_id: AD, to_ad_group_id: OTHER })).rejects.toThrow('made for AUDIO ad sets, and "Clips" takes VIDEO');
  });

  it('names what the copy does not take over', async () => {
    const own = await setup({ campaign: { objective: 'UNSET' }, ad: { status: 'REJECTED' }, group: { bid_strategy: 'AUTOBID', skad_enabled: true, cost_modifiers: [{ id: ASSET, name: 'Premium', rate: 1.2 }], targets: { ...group.targets, mood_ids: ['calm'] } } });
    const notices = (await own.call('campaign_duplicate', copy)).preview.review.notices.join('\n');
    for (const part of ['normal auction campaign', 'sets the bid of ad set "Germany" itself', 'SKAdNetwork', 'price adjustments', 'not copied: mood_ids', 'rejected ad "Spot"']) expect(notices).toContain(part);
    await own.run('campaign_duplicate', { ...copy, include: 'ad_groups' });
    expect(own.writes[0]![2]).toEqual({ name: 'Copy', purchase_order: 'PO-1', delivery_goal_group: 'AWARENESS' });
    expect(own.writes[2]![2]).not.toHaveProperty('bid_micro_amount');
  });

  it('refuses what cannot be copied before approval', async () => {
    const refused = async (change: Parameters<typeof setup>[0], reason: string, input: Row = {}) => { const own = await setup(change); await expect(own.call('campaign_duplicate', { ...copy, ...input })).rejects.toThrow(reason); expect(own.writes).toEqual([]); };
    await refused({ campaign: { ad_account_id: OTHER } }, 'another account');
    await refused({ campaign: { status: 'ARCHIVED' } }, 'archived');
    await refused({ group: { bid_strategy: 'UNSET', cost_model: 'FCPM' } }, 'reserved at a fixed price');
    await refused({ group: { asset_format: 'MULTI' } }, 'mixes ad formats');
    await refused({ group: { budget: { micro_amount: 5, type: 'LIFETIME' }, end_time: null } }, 'needs an end date');
    await refused({ group: { budget: { micro_amount: 5, type: 'LIFETIME' } } }, 'needs an end date', { end_time: null });
    await refused({}, 'campaign names of 2 to 200 characters', { name: 'x' });
    await refused({}, 'campaign names of 2 to 200 characters', { name: 'x'.repeat(201) });
    await refused({ ad: { catalog: { id: ASSET } } }, 'Copy without the ads');
  });
});
