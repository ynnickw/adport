import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppleAdsClient } from '../src/client.js';
import { AppleAdsProvider } from '../src/provider.js';
import { appleTools } from '../src/tools.js';

// Answers and requests follow the Apple Ads Platform API v1 reference and Apple's Node SDK 1.125.1, read on 2026-12-26.
type Row = Record<string, any>;
const ACCOUNT = '777', NOW = '2026-12-26T12:00:00.000Z', dirs: string[] = [], { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const credentials = { clientId: 'test', teamId: 'test', keyId: 'test', privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
afterEach(async () => { vi.useRealTimers(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

const eur = (amount: string) => ({ amount, currency: 'EUR' }), readOnly = { adAccountId: 777, systemStatus: 'RUNNING', systemStatusReasons: [], displayStatus: 'RUNNING', deleted: false, creationTime: '2026-01-10T08:00:00.000', modificationTime: '2026-01-10T08:00:00.000' };
const campaign: Row = {
  ...readOnly, id: 11, name: 'Brand', status: 'ENABLED', billingEvent: 'TAPS', paymentModel: 'LOC', promotedObjectType: 'APPSTORE_APP', promotedObjectId: '123', startTime: '2026-02-01T00:00:00.000', endTime: '2027-03-31T23:59:59.000',
  dailyBudget: { value: eur('50.00') }, sharedBudgets: [{ budgetId: 5 }], bidStrategy: { bidStrategyType: 'MANUAL_CPT', bidStrategyGoal: 'TAP' }, targeting: { supplySource: { include: ['APPSTORE'] }, supplyPlacement: { include: ['APPSTORE_SEARCH_RESULTS'] }, countryOrRegion: { include: ['DE'], exclude: [] } },
  invoiceDetail: { orderNumber: 'PO-1', clientName: '', primaryBuyerName: 'Buyer', primaryBuyerEmail: 'buyer@example.com', billingEmail: 'billing@example.com' }, regulationResponses: [{ regulationType: 'CAMPAIGN_SAPIN_LAW', responseValue: 'NOT_AGENT' }, { regulationType: 'CAC', responseValue: 'NOT_ANSWERED' }],
};
const group: Row = {
  ...readOnly, id: 21, campaignId: 11, name: 'Exact', status: 'ENABLED', pricingModel: 'CPT', automatedKeywordsOptIn: false, automatedKeywordsRequired: false, startTime: '2026-02-01T00:00:00.000', endTime: null, bidStrategy: { bidStrategyType: 'MANUAL_CPT', bidStrategyGoal: 'TAP', bid: eur('1.20') }, cpaCap: { value: eur('10') },
  targeting: { deviceClass: { include: ['IPHONE'] }, appDownloader: { include: [], exclude: ['123'] }, minAge: { include: null }, mood: { include: ['X'] } },
};
const ad: Row = { ...readOnly, id: 31, campaignId: 11, adGroupId: 21, creativeId: 41, name: 'Page A', status: 'ENABLED' };
const creative: Row = { id: 41, adAccountId: 777, name: 'A', creativeType: 'CUSTOM_PRODUCT_PAGE', systemStatus: 'VALID', deleted: false };
const word = (id: number, text: string, more: Row = {}) => ({ id, adAccountId: 777, campaignId: 11, adGroupId: 21, text, matchType: 'EXACT', status: 'ENABLED', displayStatus: 'RUNNING', deleted: false, ...more });

interface Data { campaigns?: Row[]; groups?: Row[]; ads?: Row[]; creatives?: Row[]; keywords?: Row[]; negatives?: Row[]; answer?: (path: string, body: Row) => Row | undefined }
async function setup(data: Data = {}, policy = DEFAULT_POLICY) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  const dir = await mkdtemp(join(tmpdir(), 'adport-copies-')), writes: Array<{ path: string; method?: string; body: Row }> = [], reads: Array<{ path: string; body?: Row }> = []; dirs.push(dir);
  const store: Record<string, Row[]> = {
    campaigns: data.campaigns ?? [campaign], adgroups: data.groups ?? [group], ads: data.ads ?? [ad], creatives: data.creatives ?? [creative],
    keywords: data.keywords ?? [word(1, 'red shoes', { bid: eur('0.90'), status: 'PAUSED' }), word(2, 'blue shoes', { bid: null })], 'negative-keywords': data.negatives ?? [word(3, 'free', { adGroupId: null, matchType: 'BROAD' }), word(4, 'cheap')],
  };
  let next = 100;
  const provider = new AppleAdsProvider(new AppleAdsClient(credentials, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    if (new URL(String(raw)).hostname === 'appleid.apple.com') return Response.json({ access_token: 'token', expires_in: 3600 });
    const path = String(raw).replace('https://api.ads.apple.com/v1/', ''), body = init.body ? JSON.parse(String(init.body)) as Row : undefined, [name = '', id = ''] = path.split('/');
    expect((init.headers as Row)['X-AP-Context']).toMatch(/^adAccountId=\d+$/);
    if (init.method === 'GET') { reads.push({ path }); const found = store[name]!.find(value => String(value.id) === id); return found ? Response.json({ result: found }) : Response.json({ error: { code: 'NOT_FOUND', message: 'No such object' } }, { status: 404 }); }
    if (id === 'query') {
      reads.push({ path, body });
      const matches = (value: Row) => body!.filters.every((filter: Row) => filter.operator === 'IS_NULL' ? value[filter.field] == null : filter.value.map(String).includes(String(value[filter.field]))), { offset, pageSize } = body!.pagination;
      return Response.json({ result: store[name]!.filter(matches).slice(offset, offset + pageSize) });
    }
    writes.push({ path, method: init.method, body: body! });
    return Response.json(data.answer?.(path, body!) ?? { result: id === 'bulk-create' ? body!.items.map((item: Row) => ({ correlationId: item.correlationId, success: true })) : { id: next++ } });
  }) as typeof fetch));
  const engine = new PolicyEngine(policy, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit'))), runtime = await createContext({ engine, providerModules: [{ provider, tools: appleTools(provider) }] });
  const call = (level: string, input: Row) => runtime.registry.call(`${level}_duplicate`, { provider: 'apple', account_id: ACCOUNT, ...(level === 'campaign' ? { name: 'Copy' } : {}), ...input }, runtime.ctx) as Promise<Row>;
  return { writes, reads, call, apply: async (level: string, input: Row) => { const preview = await call(level, input); expect(writes).toEqual([]); return { preview: preview.preview as Row, result: (await call(level, { ...input, pending_operation_id: preview.pending_operation_id })).result as Row }; } };
}

describe('Apple copies', () => {
  it('copies a campaign with its budget orders, ad groups, keywords, exclusions and ads', async () => {
    const own = await setup(), { preview, result } = await own.apply('campaign', { campaign_id: '11' });
    expect(preview.budgetDeltas).toEqual([{ target: 'new campaign "Copy" daily budget', kind: 'daily', toMicros: 50_000_000, currency: 'EUR' }, { target: 'copied ad group "Exact" bid', kind: 'bid', toMicros: 1_200_000, currency: 'EUR' }, { target: 'copied ad group "Exact" CPA cap', kind: 'bid', toMicros: 10_000_000, currency: 'EUR' }]);
    expect(preview.review.notices).toEqual(expect.arrayContaining(['The copy uses the same budget orders as the original.', 'The targeting "mood" is not copied.', 'Apple has refused new ads in a search results campaign before. If it does so again, the result says it.']));
    expect(own.writes).toEqual([
      { path: 'campaigns', method: 'POST', body: {
        adAccountId: 777, name: 'Copy', status: 'PAUSED', billingEvent: 'TAPS', promotedObjectType: 'APPSTORE_APP', promotedObjectId: '123', dailyBudget: { value: eur('50.00') }, sharedBudgets: [{ budgetId: 5 }], bidStrategy: { bidStrategyType: 'MANUAL_CPT', bidStrategyGoal: 'TAP' },
        targeting: { supplySource: { include: ['APPSTORE'] }, supplyPlacement: { include: ['APPSTORE_SEARCH_RESULTS'] }, countryOrRegion: { include: ['DE'] } }, endTime: '2027-03-31T23:59:59.000',
        invoiceDetail: { orderNumber: 'PO-1', primaryBuyerName: 'Buyer', primaryBuyerEmail: 'buyer@example.com', billingEmail: 'billing@example.com' }, regulationResponses: [{ regulationType: 'CAMPAIGN_SAPIN_LAW', responseValue: 'NOT_AGENT' }],
      } },
      { path: 'negative-keywords/bulk-create', method: 'POST', body: { allowPartialSuccess: false, items: [{ correlationId: 0, data: { campaignId: 100, text: 'free', matchType: 'BROAD', status: 'ENABLED' } }] } },
      { path: 'adgroups', method: 'POST', body: {
        campaignId: 100, name: 'Exact', status: 'ENABLED', pricingModel: 'CPT', automatedKeywordsOptIn: false, automatedKeywordsRequired: false, startTime: '2026-12-26T12:05:00.000', bidStrategy: { bidStrategyType: 'MANUAL_CPT', bidStrategyGoal: 'TAP', bid: eur('1.20') }, cpaCap: { value: eur('10') },
        targeting: { deviceClass: { include: ['IPHONE'] }, appDownloader: { exclude: ['123'] } },
      } },
      { path: 'keywords/bulk-create', method: 'POST', body: { allowPartialSuccess: false, items: [{ correlationId: 0, data: { adGroupId: 101, text: 'red shoes', matchType: 'EXACT', status: 'PAUSED', bid: eur('0.90') } }, { correlationId: 1, data: { adGroupId: 101, text: 'blue shoes', matchType: 'EXACT', status: 'ENABLED' } }] } },
      { path: 'negative-keywords/bulk-create', method: 'POST', body: { allowPartialSuccess: false, items: [{ correlationId: 0, data: { adGroupId: 101, text: 'cheap', matchType: 'EXACT', status: 'ENABLED' } }] } },
      { path: 'ads', method: 'POST', body: { adGroupId: 101, creativeId: 41, name: 'Page A', status: 'ENABLED' } },
    ]);
    expect(own.reads.find(read => read.path === 'negative-keywords/query')!.body).toEqual({ filters: [{ field: 'campaignId', operator: 'EQUALS', value: ['11'] }, { field: 'adGroupId', operator: 'IS_NULL' }], sorting: [{ field: 'id', order: 'ASC' }], pagination: { offset: 0, pageSize: 1000 } });
    expect(result).toMatchObject({ resourceIds: ['100', '101', '102'], details: { campaign_id: '100', status: 'paused' } });
  });

  it('copies one ad group paused into another campaign, with new dates in UTC and all its keywords', async () => {
    const other = { ...campaign, id: 12, name: 'Austria', status: 'PAUSED', targeting: { ...campaign.targeting, countryOrRegion: { include: ['AT'] } } }, many = Array.from({ length: 1001 }, (_, index) => word(index + 1, `word ${index}`));
    const own = await setup({ campaigns: [campaign, other], keywords: many, negatives: [] }), { preview } = await own.apply('ad_group', { ad_group_id: '21', to_campaign_id: '12', include: 'nothing', start_time: '2027-01-05T09:00:00+01:00', end_time: '2027-02-01T00:00:00+01:00' });
    expect(own.writes[0]).toMatchObject({ path: 'adgroups', body: { campaignId: 12, name: 'Exact - Copy', status: 'PAUSED', startTime: '2027-01-05T08:00:00.000', endTime: '2027-01-31T23:00:00.000' } });
    expect(own.writes.slice(1).map(write => [write.path, write.body.items.length])).toEqual([...Array(10).fill(['keywords/bulk-create', 100]), ['keywords/bulk-create', 1]]);
    expect(preview.review.notices).toContain('Campaign "Austria" runs in other countries than the original (AT instead of DE).');
  });

  it('leaves the start of an automated ad group to Apple', async () => {
    const auto = { bidStrategyType: 'MAX_CONVERSIONS', bidStrategyGoal: 'INSTALL', bid: eur('5') };
    const own = await setup({ campaigns: [{ ...campaign, bidStrategy: { ...auto, bid: null } }], groups: [{ ...group, automatedKeywordsOptIn: true, automatedKeywordsRequired: true, bidStrategy: auto }], keywords: [], negatives: [], ads: [] }), { preview } = await own.apply('ad_group', { ad_group_id: '21' });
    expect(own.writes).toHaveLength(1); expect(own.writes[0]!.body).toMatchObject({ automatedKeywordsRequired: true, bidStrategy: auto }); expect(own.writes[0]!.body).not.toHaveProperty('startTime');
    expect(preview.review.notices).toContain('Apple sets the start of ad group "Exact" itself.');
  });

  it('copies a Maps campaign for every place in Maps, and leaves out ads whose creative is not valid', async () => {
    const maps = { ...campaign, promotedObjectType: 'BUSINESS_BRAND', promotedObjectId: '987', billingEvent: 'IMPRESSIONS', sharedBudgets: null, invoiceDetail: null, regulationResponses: null, startTime: '2027-01-10T00:00:00.000', endTime: null, bidStrategy: { bidStrategyType: 'MANUAL_CPM', bidStrategyGoal: 'IMPRESSION' }, targeting: { supplySource: { include: ['MAPS'] }, supplyPlacement: { include: ['MAPS_SEARCH_RESULTS', 'MAPS_SEARCH_HOME'] }, countryOrRegion: { include: ['US'] } } };
    const own = await setup({ campaigns: [maps], groups: [{ ...group, status: 'PAUSED', pricingModel: 'CPM', cpaCap: null, targeting: { locationGroup: { include: ['64'] } } }, { ...group, id: 22, name: 'Old', pricingModel: 'CPA' }], keywords: [], negatives: [], ads: [ad, { ...ad, id: 32, name: 'New', creativeId: 42, status: 'PAUSED' }, { ...ad, id: 33, name: 'Gone', creativeId: 43 }], creatives: [creative, { ...creative, id: 42, systemStatus: 'PENDING' }] });
    const { preview } = await own.apply('campaign', { campaign_id: '11' });
    expect(own.writes.map(write => write.path)).toEqual(['campaigns', 'adgroups', 'ads']);
    expect(own.writes[0]!.body).toMatchObject({ promotedObjectType: 'BUSINESS_BRAND', promotedObjectId: '987', billingEvent: 'IMPRESSIONS', startTime: '2027-01-10T00:00:00.000', targeting: { supplySource: { include: ['MAPS'] }, countryOrRegion: { include: ['US'] } } });
    expect(own.writes[0]!.body.targeting).not.toHaveProperty('supplyPlacement');
    expect(own.writes[1]!.body).toMatchObject({ status: 'PAUSED', pricingModel: 'CPM', targeting: { locationGroup: { include: ['64'] } } });
    expect(preview.review.notices).toEqual(expect.arrayContaining(['Ad group "Old" is left out. Apple no longer creates ad groups with CPA pricing.', 'Ad "New" is left out. Apple only takes creatives that are valid, and this one is pending.', 'Ad "Gone" is left out. Its creative was deleted.']));
  });

  it('shows the keywords that are created and checks their highest bid against the policy', async () => {
    const keywords = [word(1, 'red shoes', { bid: eur('0.90') }), word(2, 'blue shoes', { bid: eur('40') }), word(3, 'green shoes')], policy = { ...DEFAULT_POLICY, max_daily_budget_micros: 60_000_000 };
    const own = await setup({ keywords }, policy), { preview } = await own.call('campaign', { campaign_id: '11' });
    expect(preview.review.notices).toEqual(expect.arrayContaining(['The campaign is copied with 1 negative keyword.', 'Ad group "Exact" is copied with 3 keywords and 1 negative keyword.', 'The bid shown for ad group "Exact" is the highest one, including the bids of its keywords.']));
    expect(preview.budgetDeltas).toContainEqual({ target: 'copied ad group "Exact" bid', kind: 'bid', toMicros: 40_000_000, currency: 'EUR' });
    const capped = await setup({ keywords }, { ...policy, max_daily_budget_micros: 20_000_000 });
    await expect(capped.call('ad_group', { ad_group_id: '21' })).rejects.toThrow('exceeds the absolute budget cap'); expect(capped.writes).toEqual([]);
  });

  it('counts only what can be copied toward the size of one approval', async () => {
    const groups = (retired: number, usable: number) => Array.from({ length: retired + usable }, (_, index) => ({ ...group, id: 1000 + index, name: `Group ${index}`, pricingModel: index < retired ? 'CPA' : 'CPT' }));
    const own = await setup({ groups: groups(50, 40), keywords: [], negatives: [] }), { preview } = await own.apply('campaign', { campaign_id: '11', include: 'ad_groups' });
    expect(preview.review.fields).toContainEqual({ label: 'Ad groups', after: '40' }); expect(own.writes.filter(write => write.path === 'adgroups')).toHaveLength(40);
    const more = await setup({ groups: groups(20, 60) }); await expect(more.call('campaign', { campaign_id: '11', include: 'ad_groups' })).rejects.toThrow('copies up to 50 objects');
    const ads = Array.from({ length: 70 }, (_, index) => ({ ...ad, id: 2000 + index, creativeId: index < 50 ? 43 : 41 })), one = await setup({ ads });
    expect((await one.call('ad_group', { ad_group_id: '21' })).preview.review.fields).toContainEqual({ label: 'Ads', after: '20' });
  });

  it('copies one ad paused with the same creative', async () => {
    const own = await setup({ groups: [group, { ...group, id: 22, name: 'Broad' }] }); await own.apply('ad', { ad_id: '31', to_ad_group_id: '22', name: 'Page A again' });
    expect(own.writes).toEqual([{ path: 'ads', method: 'POST', body: { adGroupId: 22, creativeId: 41, name: 'Page A again', status: 'PAUSED' } }]);
  });

  const other = (change: Row) => ({ campaigns: [campaign, { ...campaign, id: 12, name: 'Other', ...change }] });
  it.each([
    ['campaign', { campaign_id: '99' }, {}, 'HTTP 404'], ['campaign', { campaign_id: 'x' }, {}, 'IDs are numbers'], ['campaign', { campaign_id: '11' }, { campaigns: [{ ...campaign, deleted: true }] }, 'or it was deleted'],
    ['campaign', { campaign_id: '11' }, { campaigns: [{ ...campaign, adAccountId: 888 }] }, 'was not found in the selected ad account'], ['campaign', { campaign_id: '11' }, { campaigns: [{ ...campaign, billingEvent: 'INSTALLS' }] }, 'no longer creates campaigns that pay for installs'],
    ['campaign', { campaign_id: '11' }, { campaigns: [{ ...campaign, dailyBudget: null }] }, 'does not report a daily budget'], ['campaign', { campaign_id: '11' }, { campaigns: [{ ...campaign, endTime: '2026-06-01T00:00:00.000' }] }, 'has already ended'],
    ['ad_group', { ad_group_id: '21' }, { groups: [{ ...group, pricingModel: 'CPA' }] }, 'no longer creates ad groups with CPA pricing'],
    ['ad_group', { ad_group_id: '21', to_campaign_id: '12' }, other({ promotedObjectId: '456' }), 'Campaign "Other" promotes another app or brand'], ['ad_group', { ad_group_id: '21', to_campaign_id: '12' }, other({ targeting: { ...campaign.targeting, supplyPlacement: { include: ['APPSTORE_TODAY_TAB'] } } }), 'uses another placement (appstore today tab)'],
    ['ad_group', { ad_group_id: '21', to_campaign_id: '12' }, other({ bidStrategy: { bidStrategyType: 'MAX_CONVERSIONS', bidStrategyGoal: 'INSTALL' } }), 'uses another bid strategy (max conversions)'],
    ['ad_group', { ad_group_id: '21', to_campaign_id: '12' }, { ...other({ targeting: { ...campaign.targeting, countryOrRegion: { include: ['AT'] } } }), groups: [{ ...group, targeting: { locality: { include: ['7'] } } }] }, 'limited to places in DE'],
    ['ad', { ad_id: '31' }, { creatives: [{ ...creative, systemStatus: 'INVALID' }] }, 'this one is invalid'],
    ['ad', { ad_id: '31', start_time: '2027-01-05T09:00:00Z' }, {}, 'keeps no dates'], ['campaign', { campaign_id: '11', name: 'x'.repeat(201) }, {}, 'up to 200 characters'],
    ['ad_group', { ad_group_id: '21', end_time: '2026-12-26T12:04:00Z' }, {}, 'would end before it can start'],
  ] as Array<[string, Row, Data, string]>)('refuses %s %j before approval', async (level, input, data, message) => {
    const own = await setup(data); await expect(own.call(level, input)).rejects.toThrow(message); expect(own.writes).toEqual([]);
  });

  it('names the new ad group when its keywords are not taken', async () => {
    const broken = await setup({ answer: path => path === 'keywords/bulk-create' ? { result: [{ correlationId: 0, success: false, error: { code: 'INVALID', message: 'Not allowed.' } }] } : undefined });
    await expect(broken.apply('ad_group', { ad_group_id: '21', include: 'nothing' })).rejects.toMatchObject({ message: expect.stringContaining('Apple created ad group 100, but not all of its parts: keywords (Not allowed.). Add them there, or delete it and copy again.'), details: { resourceIds: ['100'] } });
    expect(broken.writes.map(write => write.path)).toEqual(['adgroups', 'keywords/bulk-create', 'negative-keywords/bulk-create']);
  });
});
