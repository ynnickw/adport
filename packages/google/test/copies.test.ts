import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { afterEach, describe, expect, it } from 'vitest';
import { GoogleAdsRestClient } from '../src/client.js';
import { GoogleAdsProvider } from '../src/provider.js';
import { googleTools } from '../src/tools.js';

// Answers and requests follow the Google Ads API v25 REST discovery document and field reference, read on 2026-12-26.
type Row = Record<string, any>;
const ACCOUNT = '1234567890', MANAGER = '9999999999', dirs: string[] = [], at = (service: string, id: string) => `customers/${ACCOUNT}/${service}/${id}`;
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

const customer = { currencyCode: 'EUR', timeZone: 'Europe/Berlin' };
const campaign: Row = {
  resourceName: at('campaigns', '11'), id: '11', name: 'Brand', status: 'ENABLED', advertisingChannelType: 'SEARCH', advertisingChannelSubType: 'UNSPECIFIED', experimentType: 'BASE', containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
  startDateTime: '2026-01-05 00:00:00', endDateTime: '2099-07-31 23:59:59', campaignBudget: at('campaignBudgets', '5'), labels: [at('labels', '3')], biddingStrategyType: 'TARGET_SPEND', targetSpend: { cpcBidCeilingMicros: '2500000' },
  adServingOptimizationStatus: 'OPTIMIZE', paymentMode: 'CLICKS', keywordMatchType: 'UNSPECIFIED', listingType: 'UNSPECIFIED', trackingUrlTemplate: 'https://t.example/?u={lpurl}', finalUrlSuffix: '', urlCustomParameters: [{ key: 'season', value: 'x' }],
  networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false, targetYoutube: false }, geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE', negativeGeoTargetType: 'PRESENCE' },
  targetingSetting: { targetRestrictions: [{ targetingDimension: 'AUDIENCE', bidOnly: true }] }, aiMaxSetting: { enableAiMax: false },
};
const adGroup: Row = { resourceName: at('adGroups', '21'), id: '21', name: 'Shoes', status: 'ENABLED', type: 'SEARCH_STANDARD', cpcBidMicros: '1200000', cpmBidMicros: '10000', targetCpaMicros: '0', targetRoas: 0, adRotationMode: 'OPTIMIZE', optimizedTargetingEnabled: false, labels: [at('labels', '4')] };
const rsa: Row = {
  resourceName: at('adGroupAds', '21~31'), status: 'ENABLED', labels: [at('labels', '8')],
  ad: { resourceName: at('ads', '31'), id: '31', type: 'RESPONSIVE_SEARCH_AD', displayUrl: 'example.com', devicePreference: 'UNSPECIFIED', finalUrls: ['https://example.com/shoes'], urlCustomParameters: [], responsiveSearchAd: {
    headlines: [{ text: 'Red shoes', pinnedField: 'HEADLINE_1', assetPerformanceLabel: 'BEST', policySummaryInfo: { approvalStatus: 'APPROVED' } }, { text: 'Blue shoes', assetPerformanceLabel: 'GOOD' }, { text: 'Shoes' }], descriptions: [{ text: 'Buy now' }, { text: 'Free returns' }], path1: 'shoes',
  } },
};
const tables = (): Record<string, Row[]> => ({
  names: [{ campaign: { name: 'Brand' } }, { campaign: { name: 'Other' } }],
  campaign: [{ campaign, campaignBudget: { name: 'Budget', amountMicros: '50000000', period: 'DAILY', type: 'STANDARD', deliveryMethod: 'STANDARD', explicitlyShared: false }, customer }],
  ad_group: [{ adGroup, campaign, customer }],
  ad_group_ad: [{ adGroupAd: rsa, adGroup, campaign, customer }, { adGroupAd: { status: 'PAUSED', ad: { id: '32', type: 'EXPANDED_TEXT_AD' } }, adGroup, campaign, customer }],
  campaign_criterion: [
    { type: 'LOCATION', location: { geoTargetConstant: 'geoTargetConstants/2276' }, negative: false, status: 'ENABLED', bidModifier: 1.2 }, { type: 'LANGUAGE', language: { languageConstant: 'languageConstants/1001' }, status: 'ENABLED' },
    { type: 'DEVICE', device: { type: 'DESKTOP' }, status: 'ENABLED' }, { type: 'DEVICE', device: { type: 'TABLET' }, status: 'ENABLED', bidModifier: 0 },
    { type: 'KEYWORD', keyword: { text: 'free', matchType: 'BROAD' }, negative: true, status: 'ENABLED' }, { type: 'AD_SCHEDULE', adSchedule: { dayOfWeek: 'MONDAY', startHour: 0, startMinute: 'ZERO', endHour: 12, endMinute: 'ZERO' }, status: 'ENABLED' },
  ].map((criterion, index) => ({ campaign: { id: '11' }, campaignCriterion: { resourceName: at('campaignCriteria', `11~${index}`), criterionId: String(index), ...criterion } })),
  campaign_asset: [{ campaign: { id: '11' }, campaignAsset: { resourceName: at('campaignAssets', '11~7~SITELINK'), asset: at('assets', '7'), fieldType: 'SITELINK', status: 'PAUSED' } }],
  campaign_shared_set: [{ campaign: { id: '11' }, campaignSharedSet: { resourceName: at('campaignSharedSets', '11~9'), sharedSet: at('sharedSets', '9') } }],
  conversion_goal_campaign_config: [{ conversionGoalCampaignConfig: { goalConfigLevel: 'CAMPAIGN', customConversionGoal: at('customConversionGoals', '6') } }],
  campaign_conversion_goal: [{ campaignConversionGoal: { category: 'SIGNUP', origin: 'WEBSITE', biddable: true } }, { campaignConversionGoal: { category: 'PURCHASE', origin: 'WEBSITE', biddable: false } }],
  ad_group_criterion: [
    { type: 'KEYWORD', keyword: { text: 'red shoes', matchType: 'EXACT' }, status: 'PAUSED', negative: false, cpcBidMicros: '900000', cpmBidMicros: '10000', bidModifier: 1, finalUrls: ['https://example.com/red'], labels: [at('labels', '2')] }, { type: 'KEYWORD', keyword: { text: 'used', matchType: 'PHRASE' }, status: 'ENABLED', negative: true, cpcBidMicros: '1200000' },
  ].map((criterion, index) => ({ adGroup: { id: '21' }, adGroupCriterion: { resourceName: at('adGroupCriteria', `21~${index}`), criterionId: String(index), ...criterion } })),
  ad_group_bid_modifier: [{ adGroup: { id: '21' }, adGroupBidModifier: { resourceName: at('adGroupBidModifiers', '21~30001'), device: { type: 'MOBILE' }, bidModifier: 0.8, bidModifierSource: 'AD_GROUP' } }, { adGroup: { id: '21' }, adGroupBidModifier: { resourceName: at('adGroupBidModifiers', '21~30002'), device: { type: 'TABLET' }, bidModifier: 0, bidModifierSource: 'CAMPAIGN' } }],
});

/** The rows of one table, for the ad groups that a query names, up to its limit. */
function rowsOf(data: Record<string, Row[]>, query: string): Row[] {
  const table = query.startsWith('SELECT campaign.name FROM') ? 'names' : / FROM (\w+) /.exec(query)![1]!, group = table === 'ad_group_ad' && / ad_group\.id = (\d+)/.exec(query)?.[1];
  return (data[table] ?? []).filter(row => !group || row.adGroup.id === group).slice(0, Number(/ LIMIT (\d+)/.exec(query)?.[1] ?? Infinity));
}

async function setup(change: Record<string, Row[]> = {}, answer?: (body: Row) => Response | undefined, policy = DEFAULT_POLICY) {
  const dir = await mkdtemp(join(tmpdir(), 'adport-copies-')), data = { ...tables(), ...change }, queries: string[] = [], writes: Array<{ path: string; body: Row; login: string | null }> = []; dirs.push(dir);
  let next = 100;
  const provider = new GoogleAdsProvider(new GoogleAdsRestClient({ clientId: 'c', clientSecret: 's', refreshToken: 'r', loginCustomerId: MANAGER }, 'v25', (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw));
    if (url.host === 'oauth2.googleapis.com') return Response.json({ access_token: 'token', expires_in: 3600 });
    const path = url.pathname, body = JSON.parse(String(init.body)) as Row;
    if (path === `/v25/customers/${ACCOUNT}/googleAds:search`) { queries.push(body.query); return Response.json({ results: rowsOf(data, body.query) }); }
    if (path.endsWith('googleAds:search')) return Response.json({ results: [] });
    writes.push({ path, body, login: new Headers(init.headers).get('login-customer-id') });
    return answer?.(body) ?? Response.json({ mutateOperationResponses: body.mutateOperations.map((operation: Row) => {
      const [kind, value] = Object.entries(operation)[0]! as [string, Row], service = { campaignOperation: 'campaigns', adGroupOperation: 'adGroups', adGroupAdOperation: 'adGroupAds' }[kind], id = String(next++);
      return { [kind.replace('Operation', 'Result')]: { resourceName: service ? at(service, kind === 'adGroupAdOperation' ? `${value.create.adGroup.split('/').at(-1)}~${id}` : id) : at('other', id) } };
    }) });
  }) as typeof fetch));
  const engine = new PolicyEngine(policy, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit'))), runtime = await createContext({ engine, providerModules: [{ provider, tools: googleTools(provider) }] });
  const call = (level: string, input: Row) => runtime.registry.call(`${level}_duplicate`, { provider: 'google', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>;
  return { data, queries, writes, call, apply: async (level: string, input: Row) => { const preview = await call(level, input); expect(writes).toEqual([]); return { preview, result: await call(level, { ...input, pending_operation_id: preview.pending_operation_id }) }; } };
}

describe('Google copies', () => {
  it('copies a campaign with everything in it, one whole request for each object', async () => {
    const own = await setup(), { preview, result } = await own.apply('campaign', { campaign_id: '11', name: 'Brand test' });
    expect(preview.preview.budgetDeltas).toEqual([
      { target: 'new campaign "Brand test" daily budget', kind: 'daily', toMicros: 50_000_000, currency: 'EUR' }, { target: 'new campaign "Brand test" maximum CPC bid', kind: 'bid', toMicros: 2_500_000, currency: 'EUR' },
      { target: 'copied ad group "Shoes" CPC bid', kind: 'bid', toMicros: 1_200_000, currency: 'EUR' },
      { target: 'copied ad group "Shoes" highest bid for keywords', kind: 'bid', toMicros: 900_000, currency: 'EUR' },
    ]);
    expect(preview.preview.review.notices).toEqual(expect.arrayContaining([
      'Google Search no longer takes languages for a campaign. It matches people by the language of the ads.', '1 ad in "Shoes" is left out, because Google no longer creates ads of this type.', 'Labels on keywords are not copied.', 'Labels on ads are not copied.',
    ]));
    expect(own.writes.map(({ path, login, body }) => [path, login, body.validateOnly, body.partialFailure])).toEqual(Array(3).fill([`/v25/customers/${ACCOUNT}/googleAds:mutate`, MANAGER, false, false]));
    const temporary = at('campaigns', '-1'), budget = own.writes[0]!.body.mutateOperations[0].campaignBudgetOperation.create;
    expect(budget).toEqual({ resourceName: at('campaignBudgets', '-2'), name: expect.stringMatching(/^Budget for Brand test \(\d+\)$/), explicitlyShared: false, deliveryMethod: 'STANDARD', amountMicros: '50000000' });
    expect(own.writes[0]!.body.mutateOperations.slice(1)).toEqual([
      { campaignOperation: { create: {
        resourceName: temporary, name: 'Brand test', status: 'PAUSED', campaignBudget: at('campaignBudgets', '-2'), endDateTime: '2099-07-31 23:59:59', advertisingChannelType: 'SEARCH', containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING', targetSpend: { cpcBidCeilingMicros: '2500000' },
        adServingOptimizationStatus: 'OPTIMIZE', trackingUrlTemplate: 'https://t.example/?u={lpurl}', urlCustomParameters: [{ key: 'season', value: 'x' }], networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false },
        geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE', negativeGeoTargetType: 'PRESENCE' }, targetingSetting: { targetRestrictions: [{ targetingDimension: 'AUDIENCE', bidOnly: true }] },
      } } },
      { campaignCriterionOperation: { create: { campaign: temporary, bidModifier: 1.2, location: { geoTargetConstant: 'geoTargetConstants/2276' } } } },
      { campaignCriterionOperation: { create: { campaign: temporary, bidModifier: 0, device: { type: 'TABLET' } } } },
      { campaignCriterionOperation: { create: { campaign: temporary, negative: true, keyword: { text: 'free', matchType: 'BROAD' } } } },
      { campaignCriterionOperation: { create: { campaign: temporary, adSchedule: { dayOfWeek: 'MONDAY', startHour: 0, startMinute: 'ZERO', endHour: 12, endMinute: 'ZERO' } } } },
      { campaignAssetOperation: { create: { campaign: temporary, asset: at('assets', '7'), fieldType: 'SITELINK', status: 'PAUSED' } } },
      { campaignSharedSetOperation: { create: { campaign: temporary, sharedSet: at('sharedSets', '9') } } },
      { campaignLabelOperation: { create: { campaign: temporary, label: at('labels', '3') } } },
      { campaignConversionGoalOperation: { update: { resourceName: at('campaignConversionGoals', '-1~PURCHASE~WEBSITE'), biddable: false }, updateMask: 'biddable' } },
      { campaignConversionGoalOperation: { update: { resourceName: at('campaignConversionGoals', '-1~SIGNUP~WEBSITE'), biddable: true }, updateMask: 'biddable' } },
      { conversionGoalCampaignConfigOperation: { update: { resourceName: at('conversionGoalCampaignConfigs', '-1'), customConversionGoal: at('customConversionGoals', '6') }, updateMask: 'custom_conversion_goal' } },
    ]);
    const group = at('adGroups', '-1');
    expect(own.writes[1]!.body.mutateOperations).toEqual([
      { adGroupOperation: { create: { resourceName: group, name: 'Shoes', campaign: at('campaigns', '101'), status: 'ENABLED', type: 'SEARCH_STANDARD', cpcBidMicros: '1200000', adRotationMode: 'OPTIMIZE' } } },
      { adGroupCriterionOperation: { create: { adGroup: group, status: 'PAUSED', keyword: { text: 'red shoes', matchType: 'EXACT' }, cpcBidMicros: '900000', finalUrls: ['https://example.com/red'] } } },
      { adGroupCriterionOperation: { create: { adGroup: group, status: 'ENABLED', negative: true, keyword: { text: 'used', matchType: 'PHRASE' } } } },
      { adGroupBidModifierOperation: { create: { adGroup: group, device: { type: 'MOBILE' }, bidModifier: 0.8 } } }, { adGroupLabelOperation: { create: { adGroup: group, label: at('labels', '4') } } },
    ]);
    const groupId = result.result.resourceIds[1];
    expect(own.writes[2]!.body.mutateOperations).toEqual([{ adGroupAdOperation: { create: { adGroup: at('adGroups', groupId), status: 'ENABLED', ad: {
      finalUrls: ['https://example.com/shoes'], responsiveSearchAd: { headlines: [{ text: 'Red shoes', pinnedField: 'HEADLINE_1' }, { text: 'Blue shoes' }, { text: 'Shoes' }], descriptions: [{ text: 'Buy now' }, { text: 'Free returns' }], path1: 'shoes' },
    } } } }]);
    expect(result.result.resourceIds).toHaveLength(3); expect(result.result.details).toMatchObject({ campaign_id: '101', status: 'paused' });
    expect(own.queries.every(query => query.includes('include_drafts=true'))).toBe(true);
  });

  it('uses a shared budget and a shared bid strategy again, and sends new dates as days of the account', async () => {
    const [row] = tables().campaign!, own = await setup({ campaign: [{ ...row, campaign: { ...campaign, biddingStrategy: at('biddingStrategies', '77'), biddingStrategyType: 'TARGET_CPA', targetSpend: undefined }, campaignBudget: { ...row!.campaignBudget, name: 'All', explicitlyShared: true } }] });
    const { preview } = await own.apply('campaign', { campaign_id: '11', name: 'Copy', include: 'nothing', start_time: '2098-12-31T23:30:00Z', end_time: null }), operations = own.writes[0]!.body.mutateOperations;
    expect(operations[0].campaignOperation.create).toMatchObject({ campaignBudget: at('campaignBudgets', '5'), biddingStrategy: at('biddingStrategies', '77'), startDateTime: '2099-01-01 00:00:00' });
    expect(operations[0].campaignOperation.create).not.toHaveProperty('endDateTime'); expect(operations[0].campaignOperation.create).not.toHaveProperty('targetCpa');
    expect(preview.preview.budgetDeltas).toEqual([]);
    expect(preview.preview.review.notices).toEqual(expect.arrayContaining(['The copy uses the shared budget "All" together with the original.', 'The copy uses the same shared bid strategy as the original.', 'Google counts the dates of a campaign in whole days (Europe/Berlin).']));
  });

  it.each<[string, Row, string[][]]>([
    ['TARGET_CPA', { targetCpa: { targetCpaMicros: '20000000', cpcBidCeilingMicros: '3000000', cpcBidFloorMicros: '100000' } }, [['Target CPA', '20000000'], ['Maximum CPC bid', '3000000'], ['Minimum CPC bid', '100000']]],
    ['MAXIMIZE_CONVERSIONS', { maximizeConversions: { targetCpaMicros: '7000000' } }, [['Target CPA', '7000000']]],
    ['TARGET_ROAS', { targetRoas: { targetRoas: 3, cpcBidCeilingMicros: '2000000' } }, [['Maximum CPC bid', '2000000']]],
    ['PERCENT_CPC', { percentCpc: { cpcBidCeilingMicros: '500000' } }, [['Maximum CPC bid', '500000']]],
  ])('shows the amounts of the bid strategy %s', async (biddingStrategyType, strategy, amounts) => {
    const [row] = tables().campaign!, own = await setup({ campaign: [{ ...row, campaign: { ...campaign, targetSpend: undefined, biddingStrategyType, ...strategy } }] });
    const { preview } = await own.call('campaign', { campaign_id: '11', name: 'Copy', include: 'nothing' });
    expect(preview.review.fields.filter((field: Row) => field.format === 'money').slice(1).map((field: Row) => [field.label, String(field.after)])).toEqual(amounts);
  });

  it('checks the bids of copied keywords against the policy', async () => {
    const keyword = (id: string, cpcBidMicros: string) => ({ adGroup: { id: '21' }, adGroupCriterion: { resourceName: at('adGroupCriteria', `21~${id}`), criterionId: id, type: 'KEYWORD', status: 'ENABLED', keyword: { text: `shoes ${id}`, matchType: 'EXACT' }, cpcBidMicros } });
    const own = await setup({ ad_group_criterion: [keyword('1', '900000'), keyword('2', '40000000')] }, undefined, { ...DEFAULT_POLICY, max_daily_budget_micros: 20_000_000 });
    await expect(own.call('ad_group', { ad_group_id: '21' })).rejects.toThrow('highest bid for keywords: 40000000 micros exceeds the absolute budget cap'); expect(own.writes).toEqual([]);
  });

  it('builds the product groups of a Shopping ad group in order, with "everything else"', async () => {
    const shopping = { ...campaign, advertisingChannelType: 'SHOPPING', biddingStrategyType: 'MANUAL_CPC' }, group = { ...adGroup, type: 'SHOPPING_PRODUCT_ADS' }, listing = (id: string, listingGroup: Row, more: Row = {}) => ({ adGroup: { id: '21' }, adGroupCriterion: { resourceName: at('adGroupCriteria', `21~${id}`), criterionId: id, type: 'LISTING_GROUP', status: 'ENABLED', listingGroup, ...more } }), root = at('adGroupCriteria', '21~900');
    const own = await setup({
      ad_group: [{ adGroup: group, campaign: shopping, customer }], ad_group_bid_modifier: [], ad_group_ad: [{ adGroupAd: { status: 'PAUSED', ad: { id: '33', type: 'SHOPPING_PRODUCT_AD', shoppingProductAd: {} } }, adGroup: group, campaign: shopping, customer }], campaign: [{ ...tables().campaign![0], campaign: shopping }],
      ad_group_criterion: [listing('1', { type: 'UNIT', parentAdGroupCriterion: root, caseValue: { productBrand: { value: 'Acme' } } }, { cpcBidMicros: '300000' }), listing('2', { type: 'UNIT', parentAdGroupCriterion: root, caseValue: { productBrand: {} } }, { negative: true }), listing('900', { type: 'SUBDIVISION' })],
    });
    const { preview } = await own.apply('ad_group', { ad_group_id: '21' }), group1 = at('adGroups', '-1'), temporary = (id: number) => at('adGroupCriteria', `-1~${id}`);
    expect(preview.preview.budgetDeltas).toEqual([{ target: 'new ad group "Shoes - Copy" CPC bid', kind: 'bid', toMicros: 1_200_000, currency: 'EUR' }, { target: 'new ad group "Shoes - Copy" highest bid for product groups', kind: 'bid', toMicros: 300_000, currency: 'EUR' }]);
    expect(own.writes[0]!.body.mutateOperations).toEqual([
      { adGroupOperation: { create: expect.objectContaining({ name: 'Shoes - Copy', status: 'PAUSED', campaign: at('campaigns', '11') }) } },
      { adGroupCriterionOperation: { create: { adGroup: group1, status: 'ENABLED', resourceName: temporary(-10), listingGroup: { type: 'SUBDIVISION' } } } },
      { adGroupCriterionOperation: { create: { adGroup: group1, status: 'ENABLED', cpcBidMicros: '300000', resourceName: temporary(-11), listingGroup: { type: 'UNIT', caseValue: { productBrand: { value: 'Acme' } }, parentAdGroupCriterion: temporary(-10) } } } },
      { adGroupCriterionOperation: { create: { adGroup: group1, status: 'ENABLED', negative: true, resourceName: temporary(-12), listingGroup: { type: 'UNIT', caseValue: { productBrand: {} }, parentAdGroupCriterion: temporary(-10) } } } },
      { adGroupLabelOperation: { create: { adGroup: group1, label: at('labels', '4') } } },
    ]);
    expect(own.writes[1]!.body.mutateOperations).toEqual([{ adGroupAdOperation: { create: { adGroup: at('adGroups', '100'), status: 'PAUSED', ad: { shoppingProductAd: {} } } } }]);
  });

  it('copies one ad paused, says that its name is not kept, and copies an image ad from the original', async () => {
    const own = await setup({ ad_group_ad: [tables().ad_group_ad![0]!] }), { preview, result } = await own.apply('ad', { ad_id: '31', ad_group_id: '21' });
    expect(own.writes[0]!.body.mutateOperations[0].adGroupAdOperation.create).toMatchObject({ adGroup: at('adGroups', '21'), status: 'PAUSED' });
    expect(preview.preview.review.notices).toContain('Google keeps no name for ads of this type, so the new name is not saved.'); expect(result.result.resourceIds).toEqual(['100']);
    const display = { ...campaign, advertisingChannelType: 'DISPLAY' }, image = await setup({ campaign: [{ ...tables().campaign![0], campaign: display }], ad_group: [{ adGroup, campaign: display, customer }], ad_group_ad: [{ adGroupAd: { status: 'ENABLED', ad: { id: '40', name: 'Banner', type: 'IMAGE_AD', displayUrl: 'example.com', finalUrls: ['https://example.com'] } }, adGroup, campaign: display, customer }] });
    await image.apply('ad', { ad_id: '40', ad_group_id: '21' });
    expect(image.writes[0]!.body.mutateOperations[0].adGroupAdOperation.create.ad).toEqual({ name: 'Banner - Copy', finalUrls: ['https://example.com'], displayUrl: 'example.com', imageAd: { adIdToCopyImageFrom: '40' } });
  });

  const base = tables().campaign![0]!, as = (change: Row) => ({ campaign: [{ ...base, campaign: { ...campaign, ...change } }] });
  const total = { campaign: [{ ...base, campaignBudget: { ...base.campaignBudget, amountMicros: undefined, period: 'CUSTOM_PERIOD', totalAmountMicros: '900000000' } }] };
  it.each([
    ['campaign', { campaign_id: '11', name: 'x' }, { campaign: [] }, 'was not found in the account, or it was removed'], ['campaign', { campaign_id: '11', name: 'x' }, as({ status: 'REMOVED' }), 'or it was removed'],
    ['campaign', { campaign_id: '11', name: 'x' }, as({ advertisingChannelType: 'PERFORMANCE_MAX' }), 'This one is of the type performance max'], ['campaign', { campaign_id: '11', name: 'x' }, as({ experimentType: 'EXPERIMENT' }), 'belongs to an experiment'],
    ['campaign', { campaign_id: '11', name: 'x' }, as({ containsEuPoliticalAdvertising: 'UNSPECIFIED' }), 'political ads for the EU'], ['ad_group', { ad_group_id: '21' }, { ad_group: [] }, 'This ad group was not found'], ['ad', { ad_id: '99', ad_group_id: '21' }, {}, 'This ad was not found'],
    ['ad', { ad_id: '32', ad_group_id: '21' }, { ad_group_ad: [tables().ad_group_ad![1]!] }, 'no longer creates ads of the type EXPANDED_TEXT_AD'], ['ad_group', { ad_group_id: '21', to_campaign_id: '12' }, { campaign_criterion: [], campaign_asset: [], campaign: [{ ...base, campaign: { ...campaign, id: '12', advertisingChannelType: 'DISPLAY' } }] }, 'is a Display campaign'],
    ['campaign', { campaign_id: 'x1', name: 'x' }, {}, 'Google Ads IDs are numbers'], ['campaign', { campaign_id: '11', name: 'Other' }, {}, 'already has a campaign named "Other"'],
    ['campaign', { campaign_id: '11', name: 'x'.repeat(257) }, {}, 'up to 256 characters'], ['ad_group', { ad_group_id: '21', name: 'x'.repeat(257) }, {}, 'up to 256 characters'],
    ['campaign', { campaign_id: '11', name: 'x', end_time: null }, total, 'needs an end date. Pass end_time.'],
  ] as Array<[string, Row, Record<string, Row[]>, string]>)('refuses %s %j before approval', async (level, input, change, message) => {
    const own = await setup(change); await expect(own.call(level, input)).rejects.toThrow(message); expect(own.writes).toEqual([]);
  });

  const ads = (group: string, old: number, current: number) => Array.from({ length: old + current }, (_, index) => {
    const id = `${group}${String(index).padStart(3, '0')}`;
    return { adGroupAd: index < old ? { status: 'PAUSED', ad: { id, type: 'EXPANDED_TEXT_AD' } } : { ...rsa, labels: [], ad: { ...rsa.ad, id } }, adGroup: { ...adGroup, id: group }, campaign, customer };
  });

  it('copies the ad after 50 that Google no longer creates, and counts all of them', async () => {
    const own = await setup({ ad_group_ad: ads('21', 50, 1) }), { preview, result } = await own.apply('ad_group', { ad_group_id: '21' });
    expect(preview.preview.review.notices).toContain('50 ads in "Shoes" are left out, because Google no longer creates ads of this type.');
    expect(result.applied).toBe(true);
    expect(own.writes.filter(({ body }) => body.mutateOperations[0].adGroupAdOperation)).toHaveLength(1);
  });

  it('refuses a campaign with too many ads instead of leaving some out', async () => {
    const groups = Array.from({ length: 17 }, (_, index) => String(200 + index));
    const own = await setup({ ad_group: groups.map(id => ({ adGroup: { ...adGroup, id, name: `G${id}` }, campaign, customer })), ad_group_ad: groups.flatMap(id => ads(id, 1, 2)), ad_group_criterion: [], ad_group_bid_modifier: [] });
    await expect(own.call('campaign', { campaign_id: '11', name: 'Brand test' })).rejects.toThrow('One approval copies up to 50 objects');
  });

  it('keeps a character whole when it shortens the campaign name for the budget', async () => {
    const own = await setup(); await own.apply('campaign', { campaign_id: '11', name: `${'a'.repeat(49)}😀 Sale` });
    expect(own.writes[0]!.body.mutateOperations[0].campaignBudgetOperation.create.name).toMatch(/^Budget for a{49}😀 \(\d+\)$/u);
  });

  it('names the seasonality adjustments and data exclusions that leave out the copy', async () => {
    const own = await setup({ bidding_seasonality_adjustment: [{ biddingSeasonalityAdjustment: { name: 'Black Friday' } }, { biddingSeasonalityAdjustment: { name: 'Sale' } }], bidding_data_exclusion: [{ biddingDataExclusion: { name: 'Broken tag' } }] }), { preview } = await own.call('campaign', { campaign_id: '11', name: 'x' });
    expect(preview.review.notices).toEqual(expect.arrayContaining(['Seasonality adjustments of "Brand" do not cover the copy: Black Friday, Sale.', 'Data exclusions of "Brand" do not cover the copy: Broken tag.']));
    for (const resource of ['bidding_seasonality_adjustment', 'bidding_data_exclusion']) expect(own.queries.find(query => query.includes(` FROM ${resource} `))).toMatch(new RegExp(`scope = 'CAMPAIGN' AND ${resource}.status = 'ENABLED' AND ${resource}.campaigns CONTAINS ANY \\('${at('campaigns', '11')}'\\) AND ${resource}.end_date_time > '\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d'`));
  });

  it('checks the copy again when it is approved', async () => {
    const data = tables(), own = await setup(data), input = { campaign_id: '11', name: 'x' }, preview = await own.call('campaign', input);
    own.data.names = [{ campaign: { name: 'x' } }];
    await expect(own.call('campaign', { ...input, pending_operation_id: preview.pending_operation_id })).rejects.toThrow('already has a campaign named "x"'); expect(own.writes).toEqual([]);
  });

  it('finds nothing in another account, and passes on why Google refuses a copy', async () => {
    const own = await setup(); await expect(own.call('campaign', { campaign_id: '11', name: 'x', account_id: '1111111111' })).rejects.toThrow('was not found in the account');
    const taken = await setup({}, () => Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Bad', details: [{ errors: [{ errorCode: { campaignError: 'DUPLICATE_CAMPAIGN_NAME' }, message: 'The name is taken.' }] }] } }, { status: 400 }));
    await expect(taken.apply('campaign', { campaign_id: '11', name: 'x', include: 'nothing' })).rejects.toThrow('The name is taken.'); expect(taken.writes).toHaveLength(1);
  });
});
