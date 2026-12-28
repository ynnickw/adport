import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleAdsRestClient } from '../src/client.js';
import { GoogleAdsProvider } from '../src/provider.js';
import { googleTools } from '../src/tools.js';

// Shares and user text: bidding.proto, asset_types.proto and ad_group.proto of googleapis v25, read on 2026-12-28.
// Event shapes, filters, sorting and the 30-day limit: 28 events of a live account read on 2026-12-23. Names and IDs are replaced.
type Row = Record<string, unknown>;
const account = '1234567890', customer = `customers/${account}`;
const event = (type: string, operation: string, resource: string, fields: string, before: Row, after: Row, more: Row = {}, place: Row = { campaign: { id: '20', name: 'Spring' }, adGroup: { id: '0' } }): Row => ({ ...place, changeEvent: {
  resourceName: `${customer}/changeEvents/1~0~0`, changeDateTime: '2026-12-23 05:36:21.626383', changeResourceType: type, changeResourceName: `${customer}/${resource}`, clientType: 'GOOGLE_ADS_WEB_CLIENT', userEmail: 'kim@example.com',
  oldResource: { item: before }, newResource: { item: after }, resourceChangeOperation: operation, changedFields: fields, ...more } });
const budget = event('CAMPAIGN_BUDGET', 'UPDATE', 'campaignBudgets/5', 'amountMicros', { amountMicros: '12000000' }, { amountMicros: '6000000' });
const inGroup = { campaign: { id: '20', name: 'Spring' }, adGroup: { id: '30', name: 'Shoes' } };

function setup(events: Row[], tables: Record<string, Row[] | Error> = {}) {
  const asked: string[] = [], provider = new GoogleAdsProvider(new GoogleAdsRestClient({ clientId: 'c', clientSecret: 's', refreshToken: 'r' }, 'v25', (async (raw: string | URL | Request, init: RequestInit = {}) => {
    if (String(raw).includes('oauth2')) return Response.json({ access_token: 'token', expires_in: 3600 });
    if (!String(raw).endsWith(`${customer}/googleAds:search`)) throw new Error('Only searches are expected');
    const { query } = JSON.parse(String(init.body)) as { query: string }, table = /FROM (\w+)/.exec(query)![1]!;
    asked.push(query);
    if (table === 'customer') return Response.json({ results: [{ customer: { currencyCode: 'EUR', timeZone: 'Europe/Berlin' } }] });
    if (table === 'change_event') { const until = /<= '([^']+)'/.exec(query)![1]!, limit = Number(/LIMIT (\d+)/.exec(query)![1]); return Response.json({ results: events.filter(row => String((row.changeEvent as Row).changeDateTime) <= until).slice(0, limit) }); }
    const rows = tables[table] ?? [];
    return rows instanceof Error ? Response.json({ error: { message: rows.message } }, { status: 400 }) : Response.json({ results: rows });
  }) as typeof fetch)), tool = googleTools(provider).find(item => item.name === 'google_change_history')!;
  const run = async (input: Row = {}) => { const result = await tool.handler(tool.input.parse({ account_id: '123-456-7890', ...input }) as never, {} as never); expect(tool.output!.safeParse(result).success).toBe(true); return result as { changes: Row[]; next_cursor?: string } & Row; };
  return { run, tool, asked, history: () => asked.filter(query => query.includes('FROM change_event')) };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('Google change history', () => {
  it('names the person, the tool, the object and both values', async () => {
    const own = setup([budget]);
    expect(await own.run()).toEqual({ time_zone: 'Europe/Berlin', since: '2026-12-16 11:00', until: '2026-12-23 11:00', truncated: false, changes: [
      { time: '2026-12-23 05:36', by: 'kim@example.com', with: 'Google Ads', change: 'Budget changed: amount', object: 'budget', id: '5', campaign: 'Spring', before: '12.00 EUR', after: '6.00 EUR' }] });
    expect(own.history()).toEqual([expect.stringContaining("WHERE change_event.change_date_time >= '2026-12-16 11:00:00' AND change_event.change_date_time <= '2026-12-23 11:00:00.999999' ORDER BY change_event.change_date_time DESC LIMIT 51")]);
    expect(own.tool.annotations).toMatchObject({ readOnly: true });
  });

  it.each<[string, Row, Row]>([
    ['added keyword', event('AD_GROUP_CRITERION', 'CREATE', 'adGroupCriteria/30~7', 'adGroup,criterionId,keyword.matchType,keyword.text,negative,resourceName,status', {}, { resourceName: 'x', status: 'ENABLED', keyword: { matchType: 'PHRASE', text: 'red shoes' }, criterionId: '7', adGroup: 'y', negative: false }, {}, inGroup), { change: 'Keyword added', object: 'keyword', id: '7', name: 'red shoes (phrase)', campaign: 'Spring', ad_group: 'Shoes', after: 'Enabled' }],
    ['removed negative keyword', event('CAMPAIGN_CRITERION', 'REMOVE', 'campaignCriteria/20~8', 'campaign,criterionId,keyword.matchType,keyword.text,negative,resourceName,status', { status: 'ENABLED', keyword: { matchType: 'EXACT', text: 'free' }, criterionId: '8', negative: true }, {}), { change: 'Negative keyword removed', name: 'free (exact)', before: 'Enabled' }],
    ['new campaign', event('CAMPAIGN', 'CREATE', 'campaigns/20', 'campaignBudget,id,name,networkSettings.targetSearchNetwork,resourceName,status,targetRoas.targetRoas', {}, { name: 'Spring', status: 'PAUSED', campaignBudget: `${customer}/campaignBudgets/5`, networkSettings: { targetSearchNetwork: false }, targetRoas: { targetRoas: 3.5 } }), { change: 'Campaign added', name: 'Spring', after: 'Target search network: No; Status: Paused; Target ROAS: 350%' }],
    ['campaign that was removed', event('CAMPAIGN', 'UPDATE', 'campaigns/20', 'status', { status: 'PAUSED' }, { status: 'REMOVED' }), { change: 'Campaign removed', name: 'Spring', before: 'Paused', after: 'Removed' }],
    ['renamed ad group', event('AD_GROUP', 'UPDATE', 'adGroups/30', 'cpcBidMicros,name', { name: 'SHOES', cpcBidMicros: '100000' }, { name: 'Boots', cpcBidMicros: '250000' }, {}, inGroup), { change: 'Ad group changed: CPC bid, name', name: 'Boots', before: 'CPC bid: 0.10 EUR; Name: SHOES', after: 'CPC bid: 0.25 EUR; Name: Boots' }],
    ['ad copy, only what differs', event('AD', 'UPDATE', 'ads/40', 'responsiveSearchAd.headlines', { responsiveSearchAd: { headlines: [{ text: 'SALE' }, { text: 'Same' }] } }, { responsiveSearchAd: { headlines: [{ text: 'New' }, { text: 'Same' }] } }, {}, inGroup), { change: 'Ad changed: headlines', object: 'ad', before: 'SALE', after: 'New' }],
    ['share of impressions', event('CAMPAIGN', 'UPDATE', 'campaigns/20', 'targetImpressionShare.locationFractionMicros', { targetImpressionShare: { locationFractionMicros: '500000' } }, { targetImpressionShare: { locationFractionMicros: '655000' } }), { change: 'Campaign changed: location fraction', before: '50%', after: '65.5%' }],
    ['commission', event('CAMPAIGN', 'UPDATE', 'campaigns/20', 'commission.commissionRateMicros', { commission: { commissionRateMicros: '100000' } }, { commission: { commissionRateMicros: '106000' } }), { change: 'Campaign changed: commission rate', before: '10%', after: '10.6%' }],
    ['hotel bid', event('AD_GROUP', 'UPDATE', 'adGroups/30', 'percentCpcBidMicros', { percentCpcBidMicros: '50000' }, { percentCpcBidMicros: '65000' }, {}, inGroup), { change: 'Ad group changed: percent CPC bid', before: '5%', after: '6.5%' }],
    ['feed label', event('CAMPAIGN', 'UPDATE', 'campaigns/20', 'shoppingSetting.feedLabel', { shoppingSetting: { feedLabel: 'DE' } }, { shoppingSetting: { feedLabel: 'AT' } }), { change: 'Campaign changed: feed label', before: 'DE', after: 'AT' }],
    ['snippet in capitals', event('ASSET', 'UPDATE', 'assets/9', 'structuredSnippetAsset.values', { structuredSnippetAsset: { values: ['BMW', 'Audi'] } }, { structuredSnippetAsset: { values: ['VW', 'Audi'] } }), { change: 'Asset changed: values', before: 'BMW', after: 'VW' }],
    ['sitelink text in capitals', event('ASSET', 'UPDATE', 'assets/9', 'sitelinkAsset.description1', { sitelinkAsset: { description1: 'SALE' } }, { sitelinkAsset: { description1: 'NEW' } }), { before: 'SALE', after: 'NEW' }],
    ['promotion', event('ASSET', 'CREATE', 'assets/9', 'promotionAsset.occasion,promotionAsset.percentOff,promotionAsset.promotionCode,promotionAsset.promotionTarget', {}, { promotionAsset: { occasion: 'BLACK_FRIDAY', percentOff: '200000', promotionCode: 'SAVE20', promotionTarget: 'SHOES' } }), { change: 'Asset added', after: 'Occasion: Black friday; Percent off: 20%; Promotion code: SAVE20; Promotion target: SHOES' }],
    ['call asset', event('ASSET', 'CREATE', 'assets/9', 'callAsset.callConversionReportingState,callAsset.countryCode', {}, { callAsset: { callConversionReportingState: 'DISABLED', countryCode: 'DE' } }), { after: 'Call conversion reporting state: Disabled; Country code: DE' }],
    ['change by Google', event('CAMPAIGN_BUDGET', 'UPDATE', 'campaignBudgets/5', 'amountMicros', {}, { amountMicros: '7000000' }, { userEmail: undefined, clientType: 'GOOGLE_ADS_RECOMMENDATIONS_SUBSCRIPTION' }), { by: 'Google', with: 'Automatically applied recommendation' }],
    ['change without a person', event('ASSET_SET', 'UPDATE', 'assetSets/9', '', {}, {}, { userEmail: '', clientType: 'A_NEW_CLIENT' }), { by: 'Unknown', with: 'A new client', change: 'Asset set changed', object: 'asset set' }],
  ])('makes %s readable', async (_name, row, expected) => {
    const [change] = (await setup([row]).run()).changes;
    expect(change).toMatchObject(expected);
    if (!expected.by) for (const side of ['before', 'after']) if (!(side in expected)) expect(change).not.toHaveProperty(side);
    expect(JSON.stringify(change)).not.toContain('customers/');
  });

  it('looks up keywords, ads, locations and languages that an event does not name', async () => {
    const update = (type: string, resource: string, place?: Row) => event(type, 'UPDATE', resource, 'status', { status: 'ENABLED' }, { status: 'PAUSED' }, {}, place);
    const own = setup([
      update('AD_GROUP_CRITERION', 'adGroupCriteria/30~7', inGroup), update('AD_GROUP_AD', 'adGroupAds/30~40', inGroup),
      event('CAMPAIGN_CRITERION', 'REMOVE', 'campaignCriteria/20~2616', 'campaign,criterionId,negative,resourceName,status', { status: 'ENABLED', criterionId: '2616', negative: false }, {}), update('CAMPAIGN_CRITERION', 'campaignCriteria/20~1001'),
    ], {
      ad_group_criterion: [{ adGroupCriterion: { resourceName: `${customer}/adGroupCriteria/30~7`, type: 'KEYWORD', negative: false, keyword: { text: 'red shoes', matchType: 'EXACT' } } }],
      ad_group_ad: [{ adGroupAd: { ad: { id: '40', responsiveSearchAd: { headlines: [{ text: 'Shoes that fit' }] } } } }],
      campaign_criterion: [{ campaignCriterion: { resourceName: `${customer}/campaignCriteria/20~1001`, type: 'LANGUAGE', displayName: 'de' } }],
      geo_target_constant: [{ geoTargetConstant: { id: '2616', canonicalName: 'Poland' } }], language_constant: [{ languageConstant: { id: '1001', name: 'German' } }],
    });
    expect((await own.run()).changes).toEqual([
      expect.objectContaining({ change: 'Keyword paused', name: 'red shoes (exact)' }), expect.objectContaining({ change: 'Ad paused', name: 'Shoes that fit' }),
      expect.objectContaining({ change: 'Location removed', name: 'Poland' }), expect.objectContaining({ change: 'Language paused', name: 'German' }),
    ]);
  });

  it('names a deleted keyword from another event, and still answers when nothing can be looked up', async () => {
    const change = event('AD_GROUP_CRITERION', 'UPDATE', 'adGroupCriteria/30~7', 'finalUrls', {}, { finalUrls: ['https://example.com/a'] }, {}, inGroup), removed = event('AD_GROUP_CRITERION', 'REMOVE', 'adGroupCriteria/30~7', 'keyword.text', { keyword: { text: 'red shoes', matchType: 'EXACT' } }, {}, {}, inGroup);
    expect((await setup([removed, change]).run()).changes[1]).toMatchObject({ change: 'Keyword changed: final URLs', name: 'red shoes (exact)', after: 'https://example.com/a' });
    const [alone] = (await setup([change], { ad_group_criterion: new Error('Not available') }).run()).changes;
    expect(alone).toMatchObject({ change: 'Ad group targeting changed: final URLs', id: '7' }); expect(alone).not.toHaveProperty('name');
  });

  it('reads on where it stopped, also when several changes share one moment', async () => {
    const at = (moment: string, number: number) => event('CAMPAIGN_BUDGET', 'UPDATE', `campaignBudgets/${number}`, 'amountMicros', {}, { amountMicros: '1000000' }, { changeDateTime: moment });
    const own = setup([at('2026-12-22 10:00:00.000002', 1), ...[2, 3, 4, 5, 6].map(number => at('2026-12-22 10:00:00.000001', number)), at('2026-12-20 10:00:00', 7)]), ids: unknown[] = [];
    let cursor: string | undefined;
    do { const page = await own.run({ limit: 2, ...(cursor ? { cursor } : {}) }); ids.push(...page.changes.map(change => change.id)); cursor = page.next_cursor; expect(page.truncated).toBe(Boolean(cursor)); } while (cursor);
    expect(ids).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    await expect(own.run({ cursor: "2026-12-16 11:00:00|2026-12-22 10:00:00' OR|1" })).rejects.toThrow('This cursor does not belong to google_change_history.');
  });

  it('filters by campaign, ad group, kind and dates', async () => {
    const own = setup([]);
    await own.run({ campaign_id: '20', kind: 'targeting', since: '2026-12-01', until: '2026-12-02' });
    await own.run({ ad_group_id: '30', since: '2026-12-01T22:30:00Z', until: '2026-12-02T10:00:00+05:00' });
    expect(own.history()[0]).toContain("change_date_time >= '2026-12-01 00:00:00' AND change_event.change_date_time <= '2026-12-02 23:59:59.999999' AND campaign.id = 20 AND change_event.change_resource_type IN ('AD_GROUP_CRITERION', 'CAMPAIGN_CRITERION', 'AD_GROUP_BID_MODIFIER')");
    expect(own.history()[1]).toContain("change_date_time >= '2026-12-01 23:30:00' AND change_event.change_date_time <= '2026-12-02 06:00:00.999999' AND ad_group.id = 30");
    expect(own.tool.input.safeParse({ account_id: account, campaign_id: '20', ad_group_id: '30' }).success).toBe(false);
    expect(own.tool.input.safeParse({ account_id: account, campaign_id: '20 OR 1=1' }).success).toBe(false);
  });

  it('goes back as far as Google keeps changes', async () => {
    const own = setup([]);
    expect(await own.run({ since: '2026-11-23' })).toMatchObject({ since: '2026-11-23 11:01' });
    await expect(own.run({ since: '2026-11-22' })).rejects.toThrow('Google keeps changes for 30 days. The earliest day is 2026-11-23.');
    await expect(own.run({ since: '2026-12-24' })).rejects.toThrow('since must be before until, and in the past.');
    await expect(own.run({ since: '2026-12-10', until: '2026-12-09' })).rejects.toThrow('since must be before until');
  });
});
