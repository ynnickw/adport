import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { EbayClient } from '../src/client.js';
import { EbayProvider } from '../src/provider.js';
import { ebayTools } from '../src/tools.js';

const dirs: string[] = [];
// Shapes from sell_marketing_v1_oas3.json and pl-campaign-flow-pla.html, read on 2026-12-26.
type Row = Record<string, unknown>;
const usd = (value: string) => ({ currency: 'USD', value });
const manual = {
  campaignId: '20002', campaignName: 'Priority', campaignStatus: 'RUNNING', marketplaceId: 'EBAY_US', campaignTargetingType: 'MANUAL', channels: ['ON_SITE'], startDate: '2026-01-01T00:00:00Z', endDate: '2027-02-01T00:00:00.000Z',
  fundingStrategy: { fundingModel: 'COST_PER_CLICK', biddingStrategy: 'FIXED' }, budget: { daily: { amount: usd('50.00'), budgetStatus: 'NORMAL' } }, alerts: [{ alertType: 'X' }],
};
const smart = { ...manual, campaignTargetingType: 'SMART', endDate: undefined, fundingStrategy: { fundingModel: 'COST_PER_CLICK', bidPreferences: [{ maxCpc: { amount: { currency: 'USD', value: 0.5 } } }] } };
const inside: Record<string, Row> = {
  '/ad_campaign/20002/ad_group': { total: 3, adGroups: [{ adGroupId: 'g1', name: 'Shoes', adGroupStatus: 'ACTIVE', defaultBid: usd('0.50') }, { adGroupId: 'g2', name: 'Bags', adGroupStatus: 'PAUSED', defaultBid: usd('0.70') }, { adGroupId: 'g3', name: 'Old', adGroupStatus: 'ARCHIVED', defaultBid: usd('9.00') }] },
  '/ad_campaign/20002/keyword': { total: 3, keywords: [{ adGroupId: 'g1', keywordId: 'k1', keywordText: 'red shoes', matchType: 'EXACT', keywordStatus: 'ACTIVE', bid: usd('0.90') }, { adGroupId: 'g1', keywordId: 'k2', keywordText: 'shoes', matchType: 'BROAD', keywordStatus: 'PAUSED' }, { adGroupId: 'g1', keywordId: 'k3', keywordText: 'gone', matchType: 'BROAD', keywordStatus: 'ARCHIVED' }] },
  '/negative_keyword': { total: 1, negativeKeywords: [{ adGroupId: 'g1', campaignId: '20002', negativeKeywordText: 'free', negativeKeywordMatchType: 'EXACT', negativeKeywordStatus: 'ACTIVE' }] },
  '/ad_campaign/20002/ad': { total: 4, ads: [{ adId: 'a1', adGroupId: 'g1', listingId: '111', adStatus: 'ACTIVE' }, { adId: 'a2', adGroupId: 'g1', listingId: '111', adStatus: 'ACTIVE' }, { adId: 'a3', adGroupId: 'g2', listingId: '222', adStatus: 'PAUSED' }, { adId: 'a4', adGroupId: 'g1', listingId: '333', adStatus: 'ARCHIVED' }] },
};

async function setup(campaign: Row = manual, change: { statuses?: string[]; refuse?: (route: string, body: Row) => Response | undefined; content?: Record<string, Row> } = {}) {
  const calls: Array<{ method: string; route: string; body: Row; query: Row }> = [], statuses = change.statuses ?? ['PENDING', 'RUNNING', 'PAUSED'];
  let groups = 0;
  const made = (route: string) => new Response(null, { status: 201, headers: { location: `https://api.ebay.com/sell/marketing/v1${route}` } });
  const fetchImpl = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input)), route = url.pathname.replace('/sell/marketing/v1', '');
    if (route.includes('oauth2')) return Response.json({ access_token: 't', expires_in: 7200 });
    const body = init.body ? JSON.parse(String(init.body)) as Row : {};
    calls.push({ method: init.method!, route, body, query: Object.fromEntries(url.searchParams) });
    const refused = change.refuse?.(route, body);
    if (refused) return refused;
    if (init.method === 'GET') {
      if (route === '/ad_campaign/20002') return Response.json(campaign);
      if (route === '/ad_campaign/777') return Response.json({ ...campaign, campaignId: '777', campaignStatus: statuses.length > 1 ? statuses.shift() : statuses[0] });
      return Response.json({ ...inside, ...change.content }[route] ?? { total: 0 });
    }
    if (route === '/ad_campaign') return made('/ad_campaign/777');
    if (route.endsWith('/ad_group')) return made(`${route}/n${++groups}`);
    if (route.endsWith('/pause') || init.method === 'PUT') return new Response(null, { status: 204 });
    return Response.json({ responses: (body.requests as Row[]).map((_, index) => ({ statusCode: route.includes('update') ? 200 : 201, keywordId: `new${index}` })) });
  }) as unknown as typeof fetch;
  const client = new EbayClient({ clientId: 'a', clientSecret: 'b', refreshToken: 'c' }, fetchImpl, async () => {}), provider = new EbayProvider(client, ['EBAY_US', 'EBAY_DE']);
  const dir = await mkdtemp(path.join(tmpdir(), 'adport-ebay-copies-'));
  dirs.push(dir);
  const runtime = await createContext({ engine: new PolicyEngine(DEFAULT_POLICY, new PendingStore(path.join(dir, 'pending')), new AuditLog(path.join(dir, 'audit'))), providerModules: [{ provider, tools: ebayTools(provider) }] });
  const call = (input: Row) => runtime.registry.call('campaign_duplicate', { provider: 'ebay', account_id: 'EBAY_US', campaign_id: '20002', name: 'Copy', ...input }, runtime.ctx) as Promise<Row & { preview: { budgetDeltas: Row[]; review: { notices: string[] } }; result: { resourceIds: string[] } }>;
  return { call, writes: () => calls.filter(item => item.method !== 'GET').map(({ method, route, body }) => [method, route, body]), calls, run: async (input: Row = {}) => { const { pending_operation_id } = await call(input); return call({ ...input, pending_operation_id }); } };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T10:00:00Z') }); });
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('campaign_duplicate on eBay', () => {
  it('shows the copy first and sends nothing', async () => {
    const own = await setup(), { preview } = await own.call({});
    expect(own.writes()).toEqual([]);
    expect(preview.budgetDeltas).toEqual([{ target: 'new campaign "Copy" daily budget', kind: 'daily', toMicros: 50_000_000, currency: 'USD' }, { target: 'new campaign "Copy" bid', kind: 'bid', toMicros: 900_000, currency: 'USD' }]);
    expect(preview.review.notices).toEqual(expect.arrayContaining([expect.stringContaining('creates the copy empty and then pauses it'), expect.stringContaining('adds the listings'), 'The copy gets 2 listings, 2 ad groups, 2 keywords and 1 negative keyword. The bid shown is the highest one.']));
    expect(own.calls.find(item => item.route === '/negative_keyword')!.query).toMatchObject({ campaign_ids: '20002', limit: '500' });
  });

  it('creates an empty campaign, pauses it and fills it only when it is paused', async () => {
    const own = await setup(), { result } = await own.run();
    expect(result.resourceIds).toEqual(['777']);
    expect(own.writes()).toEqual([
      ['POST', '/ad_campaign', { marketplaceId: 'EBAY_US', channels: ['ON_SITE'], campaignTargetingType: 'MANUAL', budget: { daily: { amount: usd('50.00') } }, fundingStrategy: { fundingModel: 'COST_PER_CLICK', biddingStrategy: 'FIXED' }, campaignName: 'Copy', startDate: '2026-12-26T10:00:30Z', endDate: '2027-02-01T00:00:00Z' }],
      ['POST', '/ad_campaign/777/pause', {}],
      ['POST', '/ad_campaign/777/ad_group', { name: 'Shoes', defaultBid: usd('0.50') }],
      ['POST', '/ad_campaign/777/ad_group', { name: 'Bags', defaultBid: usd('0.70') }],
      ['PUT', '/ad_campaign/777/ad_group/n2', { name: 'Bags', defaultBid: usd('0.70'), adGroupStatus: 'PAUSED' }],
      ['POST', '/ad_campaign/777/bulk_create_keyword', { requests: [{ adGroupId: 'n1', keywordText: 'red shoes', matchType: 'EXACT', bid: usd('0.90') }, { adGroupId: 'n1', keywordText: 'shoes', matchType: 'BROAD' }] }],
      ['POST', '/ad_campaign/777/bulk_update_keyword', { requests: [{ keywordId: 'new1', keywordStatus: 'PAUSED' }] }],
      ['POST', '/bulk_create_negative_keyword', { requests: [{ campaignId: '777', adGroupId: 'n1', negativeKeywordText: 'free', negativeKeywordMatchType: 'EXACT' }] }],
      ['POST', '/ad_campaign/777/bulk_create_ads_by_listing_id', { requests: [{ adGroupId: 'n1', listingId: '111' }, { adGroupId: 'n2', listingId: '222' }] }],
      ['POST', '/ad_campaign/777/bulk_update_ads_status_by_listing_id', { requests: [{ adGroupId: 'n2', listingId: '222', adStatus: 'PAUSED' }] }],
    ]);
  });

  it('copies smart targeting with its highest cost per click, and only the settings when asked', async () => {
    const own = await setup(smart, { content: { '/ad_campaign/20002/ad': { ads: [{ adId: 'a1', listingId: '111', adStatus: 'ACTIVE' }] } } });
    await own.run();
    expect(own.writes()[0]![2]).toMatchObject({ campaignTargetingType: 'SMART', fundingStrategy: { fundingModel: 'COST_PER_CLICK', bidPreferences: [{ maxCpc: { amount: usd('0.5') } }] } });
    expect(own.writes()[0]![2]).not.toHaveProperty('endDate');
    expect(own.writes().slice(2)).toEqual([['POST', '/ad_campaign/777/bulk_create_ads_by_listing_id', { requests: [{ listingId: '111' }] }]]);
    const bare = await setup();
    const { preview } = await bare.call({ include: 'nothing' });
    expect(preview.review.notices.join()).not.toContain('listings');
    expect((await bare.call({ include: 'ad_groups' })).preview.review.notices.join()).toMatch(/^(?!.*listings).*settings of the campaign and nothing inside/);
    await bare.run({ include: 'nothing' });
    expect(bare.writes().map(([, route]) => route)).toEqual(['/ad_campaign', '/ad_campaign/777/pause']);
  });

  it('adds no listings while the new campaign is not paused', async () => {
    const own = await setup(manual, { statuses: ['PENDING'] });
    await expect(own.run()).rejects.toThrow('The new eBay campaign 777 exists but is not paused. It has no listings, so nothing runs.');
    expect(own.writes()).toHaveLength(1);
    const syncing = await setup(manual, { statuses: ['RUNNING', 'RUNNING', 'PAUSED'], refuse: (() => { let first = true; return (route: string) => { if (!route.endsWith('/pause') || !first) return undefined; first = false; return Response.json({ errors: [{ errorId: 35061, category: 'BUSINESS', message: 'syncing' }] }, { status: 409 }); }; })() });
    await expect(syncing.run({ include: 'nothing' })).resolves.toMatchObject({ result: { resourceIds: ['777'] } });
  });

  it('names the new campaign when eBay refuses a listing', async () => {
    const own = await setup(manual, { refuse: (route, body) => route.endsWith('bulk_create_ads_by_listing_id') ? Response.json({ responses: (body.requests as Row[]).map((row, index) => index ? { statusCode: 201 } : { statusCode: 400, listingId: row.listingId, errors: [{ errorId: 35048, message: 'The listing has ended.' }] }) }, { status: 207 }) : undefined });
    await expect(own.run()).rejects.toThrow('The new eBay campaign 777 is paused but not complete. Compare its ad groups, keywords and listings with the original, or end it. eBay refused 1 part. listing 111: The listing has ended.');
  });

  it.each([
    ['a General campaign', { ...manual, fundingStrategy: { fundingModel: 'COST_PER_SALE', bidPercentage: '5.0' }, campaignCriterion: { selectionRules: [] } }, 'only one General campaign'],
    ['an Offsite campaign', { ...manual, channels: ['OFF_SITE'] }, 'Offsite campaigns cannot be copied'],
    ['a deleted campaign', { ...manual, campaignStatus: 'DELETED' }, 'is deleted'],
    ['an ended campaign with its listings', { ...manual, campaignStatus: 'ENDED' }, 'include "nothing"'],
    ['a campaign of another marketplace', { ...manual, marketplaceId: 'EBAY_DE' }, 'belongs to EBAY_DE'],
  ])('refuses %s before approval', async (_label, campaign, message) => {
    const own = await setup(campaign);
    await expect(own.call({})).rejects.toThrow(message);
    expect(own.writes()).toEqual([]);
  });

  it.each([
    ['a later start, which eBay could not pause', { start_time: '2027-01-10T00:00:00Z' }, 'Leave out start_time'],
    ['a name that is too long', { name: 'x'.repeat(81) }, 'up to 80 characters'],
    ['a name with a character that eBay does not allow', { name: 'Shoes <new>' }, 'without < and >'],
  ])('refuses %s in the preview', async (_label, input, message) => {
    const own = await setup();
    await expect(own.call(input)).rejects.toThrow(message);
    expect(own.writes()).toEqual([]);
  });
});
