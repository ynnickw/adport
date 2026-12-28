import { describe, expect, it } from 'vitest';
import { GoogleAdsRestClient } from '../src/client.js';
import { GoogleAdsProvider } from '../src/provider.js';
import { googleTools } from '../src/tools.js';

// Rows, filters and the validate-only requests to observe, target and exclude were checked with a live account on 2026-12-23. Names and IDs are replaced.
type Row = Record<string, any>;
const ACCOUNT = '1234567890', customer = `customers/${ACCOUNT}`, LIST = `${customer}/userLists/70`;
const list = (more: Row = {}): Row => ({ userList: { id: '70', name: 'Buyers', type: 'CRM_BASED', readOnly: false, membershipStatus: 'OPEN', accountUserListStatus: 'ENABLED', membershipLifeSpan: '540', sizeForSearch: '4000', sizeForDisplay: '2500', matchRatePercentage: 61, crmBasedUserList: { uploadKeyType: 'CONTACT_INFO' }, ...more } });
const setting = (bidOnly: boolean) => ({ targetingSetting: { targetRestrictions: [{ targetingDimension: 'AGE_RANGE', bidOnly: true }, { targetingDimension: 'AUDIENCE', bidOnly }] } });
const campaign = (more: Row = {}) => ({ id: '20', name: 'Spring', status: 'ENABLED', ...more }), group = (more: Row = {}) => ({ id: '30', name: 'Shoes', status: 'ENABLED', ...more });
const inCampaign = (userList = LIST, negative = false): Row => ({ campaignCriterion: { resourceName: `${customer}/campaignCriteria/20~${userList.split('/').at(-1)}`, negative, type: 'USER_LIST', userList: { userList } } });

function setup(tables: Record<string, Row[]>) {
  const asked: string[] = [], sent: Row[] = [], provider = new GoogleAdsProvider(new GoogleAdsRestClient({ clientId: 'c', clientSecret: 's', refreshToken: 'r' }, 'v25', (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = String(raw);
    if (url.includes('oauth2')) return Response.json({ access_token: 'token', expires_in: 3600 });
    const body = JSON.parse(String(init.body)) as Row;
    if (url.endsWith(':search')) { asked.push(body.query); return Response.json({ results: tables[/FROM (\w+)/.exec(body.query)![1]!] ?? [] }); }
    sent.push({ path: url.split(`${customer}/`)[1], ...body });
    if (body.validateOnly) return Response.json({});
    return Response.json(url.endsWith('googleAds:mutate') ? { mutateOperationResponses: body.mutateOperations.map(() => ({ campaignResult: { resourceName: `${customer}/campaigns/20` } })) } : { results: [{ resourceName: LIST }] });
  }) as typeof fetch)), tools = googleTools(provider);
  const operation = (tool: string, payload: Row) => ({ tool, provider: 'google', accountId: ACCOUNT, kind: 'update' as const, payload: tools.find(item => item.name === tool)!.input.parse({ account_id: ACCOUNT, ...payload }) as Row });
  const use = (payload: Row, tool = 'google_set_audience') => ({ preview: () => provider.previewWrite(operation(tool, { audience_id: '70', ...payload }), {} as never), apply: () => provider.applyWrite(operation(tool, { audience_id: '70', ...payload }), {} as never) });
  const read = async (input: Row = {}) => { const tool = tools.find(item => item.name === 'google_audiences')!, result = await tool.handler(tool.input.parse({ account_id: ACCOUNT, ...input }) as never, {} as never); expect(tool.output!.safeParse(result).success).toBe(true); return result as Row; };
  return { asked, sent, use, read };
}
const fields = (preview: Row) => Object.fromEntries(preview.review.fields.map((field: Row) => [field.label, field.before === undefined ? field.after : `${field.before} > ${field.after}`]));

describe('google_audiences', () => {
  it('lists audiences page by page and says which ones take people', async () => {
    const own = setup({ user_list: [list(), list({ id: '69', name: 'All visitors', type: 'RULE_BASED', readOnly: true, matchRatePercentage: undefined, crmBasedUserList: undefined }), list({ id: '68' })] }), page = await own.read({ limit: 2, search: "50%_off's [new]" });
    expect(page).toEqual({ truncated: true, next_cursor: '69', audiences: [
      { id: '70', name: 'Buyers', kind: 'customer list', open: true, can_add_people: true, can_delete: true, people_on_search: 4000, people_on_display: 2500, match_rate: '61%', days_kept: 540 },
      { id: '69', name: 'All visitors', kind: 'website or app visitors', open: true, can_add_people: false, can_delete: false, people_on_search: 4000, people_on_display: 2500, days_kept: 540 },
    ] });
    expect(own.asked[0]).toContain("WHERE user_list.name LIKE '%50[%][_]off\\'s [[]new[]]%' ORDER BY user_list.id DESC LIMIT 3");
    await own.read({ customer_lists_only: true, cursor: '69' });
    expect(own.asked[1]).toContain("WHERE user_list.type = 'CRM_BASED' AND user_list.id < 69 ORDER BY");
  });

  it('shows where an audience is used and how', async () => {
    const own = setup({ user_list: [list()], campaign_criterion: [{ campaign: campaign(setting(true)), campaignCriterion: { negative: false } }, { campaign: campaign({ id: '21', name: 'Brand', status: 'PAUSED' }), campaignCriterion: { negative: true } }], ad_group_criterion: [{ campaign: campaign(), adGroup: group(), adGroupCriterion: {} }] });
    expect((await own.read({ audience_id: '70' })).audiences[0].used_in).toEqual([
      { level: 'campaign', id: '20', name: 'Spring', use: 'observe', status: 'enabled' }, { level: 'campaign', id: '21', name: 'Brand', use: 'exclude', status: 'paused' }, { level: 'ad group', id: '30', name: 'Shoes', campaign: 'Spring', use: 'target', status: 'enabled' }]);
    await expect(setup({}).read({ audience_id: '70' })).rejects.toThrow('Google has no audience 70 in this account');
    for (const [places, truncated] of [[50, false], [51, true]] as const) {
      const many = await setup({ user_list: [list()], campaign_criterion: Array.from({ length: places }, (_, index) => ({ campaign: campaign({ id: String(index + 1) }), campaignCriterion: { negative: false } })) }).read({ audience_id: '70' });
      expect([many.audiences[0].used_in.length, many.truncated]).toEqual([50, truncated]);
    }
  });
});

describe('google_set_audience', () => {
  it('limits a running campaign to an audience, keeps its other settings and warns', async () => {
    const own = setup({ user_list: [list()], campaign: [{ campaign: campaign(setting(true)) }] }), preview = await own.use({ campaign_id: '20', use: 'target' }).preview() as Row;
    expect(fields(preview)).toEqual({ Audience: 'Buyers, customer list', Campaign: 'Spring', Use: 'Not used > Target' });
    expect(preview).toMatchObject({ serverValidated: true, review: { title: 'Target audience', notices: ['Only people in this audience will see these ads. The campaign is running, so this starts right away.'] } });
    await expect(own.use({ campaign_id: '20', use: 'target' }).apply()).resolves.toMatchObject({ applied: true, resourceIds: [`${customer}/campaigns/20`], details: { audience_id: '70', campaign_id: '20', use: 'target' } });
    const mutateOperations = [
      { campaignOperation: { update: { resourceName: `${customer}/campaigns/20`, targetingSetting: { targetRestrictions: [{ targetingDimension: 'AGE_RANGE', bidOnly: true }, { targetingDimension: 'AUDIENCE', bidOnly: false }] } }, updateMask: 'targeting_setting.target_restrictions' } },
      { campaignCriterionOperation: { create: { campaign: `${customer}/campaigns/20`, userList: { userList: LIST } } } }];
    expect(own.sent).toEqual([{ path: 'googleAds:mutate', mutateOperations, validateOnly: true, partialFailure: false }, { path: 'googleAds:mutate', mutateOperations, validateOnly: false, partialFailure: false }]);
  });

  it('says that the other audiences change too', async () => {
    const own = setup({ user_list: [list({ sizeForSearch: '20', sizeForDisplay: '0' })], campaign: [{ campaign: campaign({ status: 'PAUSED', ...setting(true) }) }], campaign_criterion: [inCampaign(`${customer}/userLists/71`), inCampaign(`${customer}/userLists/72`), inCampaign(`${customer}/userLists/73`, true)] });
    const preview = await own.use({ campaign_id: '20', use: 'target' }).preview() as Row;
    expect(fields(preview)).toMatchObject({ 'Other audiences here': '2, observe > 2, target' });
    expect(preview.review.notices).toEqual(['Only people in the audiences of this campaign will see these ads.', 'Google has one setting for all audiences of a campaign. The 2 others change too.', 'Google shows ads to a list from 100 matched people on. This one has about 20.']);
  });

  it('turns an audience that is used into an excluded one, and takes one out', async () => {
    const own = setup({ user_list: [list()], campaign: [{ campaign: campaign() }], campaign_criterion: [inCampaign()] }), remove = { campaignCriterionOperation: { remove: `${customer}/campaignCriteria/20~70` } };
    const excluded = await own.use({ campaign_id: '20', use: 'exclude' }).preview() as Row, out = await own.use({ campaign_id: '20', use: 'none' }).preview() as Row, last = 'This was the only audience here. The ads are no longer limited to it. The campaign is running, so this starts right away.';
    expect([excluded.review.notices, out.review.notices, fields(out).Use, out.review.kind]).toEqual([[last], [last], 'Target > Not used', 'remove']);
    expect(own.sent.map(call => call.mutateOperations)).toEqual([[remove, { campaignCriterionOperation: { create: { campaign: `${customer}/campaigns/20`, negative: true, userList: { userList: LIST } } } }], [remove]]);
    await expect(own.use({ campaign_id: '20', use: 'target' }).preview()).rejects.toThrow('"Buyers" already has this use in this campaign.');
  });

  it('works on ad groups and respects a setting of the campaign', async () => {
    const own = setup({ user_list: [list()], ad_group: [{ campaign: campaign(), adGroup: group() }] });
    expect(fields(await own.use({ ad_group_id: '30', use: 'observe' }).preview() as Row)).toMatchObject({ 'Ad group': 'Shoes in Spring', Use: 'Not used > Observe' });
    expect(own.sent[0]!.mutateOperations).toEqual([
      { adGroupOperation: { update: { resourceName: `${customer}/adGroups/30`, targetingSetting: { targetRestrictions: [{ targetingDimension: 'AUDIENCE', bidOnly: true }] } }, updateMask: 'targeting_setting.target_restrictions' } },
      { adGroupCriterionOperation: { create: { adGroup: `${customer}/adGroups/30`, userList: { userList: LIST } } } }]);
    // Google refuses the setting on an ad group when its campaign has one.
    const bound = setup({ user_list: [list()], ad_group: [{ campaign: campaign(setting(true)), adGroup: group() }] });
    await bound.use({ ad_group_id: '30', use: 'observe' }).preview();
    expect(bound.sent[0]!.mutateOperations).toEqual([{ adGroupCriterionOperation: { create: { adGroup: `${customer}/adGroups/30`, userList: { userList: LIST } } } }]);
    await expect(bound.use({ ad_group_id: '30', use: 'target' }).preview()).rejects.toThrow('The campaign "Spring" sets "Observe" for the audiences of all its ad groups.');
  });

  it('refuses what cannot work before it asks Google', async () => {
    const place = { campaign: [{ campaign: campaign() }] };
    await expect(setup({ user_list: [list({ membershipStatus: 'CLOSED' })], ...place }).use({ campaign_id: '20', use: 'target' }).preview()).rejects.toThrow('This audience is closed');
    await expect(setup({ user_list: [list()] }).use({ campaign_id: '20', use: 'target' }).preview()).rejects.toThrow('Google has no campaign 20');
    await expect(setup({ user_list: [list()], ...place }).use({ campaign_id: '20', use: 'none' }).preview()).rejects.toThrow('"Buyers" is not used in this campaign.');
    expect(() => setup({}).use({ campaign_id: '20', ad_group_id: '30', use: 'none' }).preview()).toThrow('either campaign_id or ad_group_id');
  });
});

describe('google_delete_audience', () => {
  it('shows where the audience is used and deletes it after approval', async () => {
    const own = setup({ user_list: [list()], campaign_criterion: [{ campaign: campaign(), campaignCriterion: { negative: true } }] }), run = own.use({}, 'google_delete_audience'), preview = await run.preview() as Row;
    expect(fields(preview)).toEqual({ Kind: 'customer list', People: 'About 4,000', 'Used in': 'Spring' });
    expect(preview.review.notices).toEqual(['This cannot be undone.', 'Campaigns that exclude these people will reach them again.']);
    await expect(run.apply()).resolves.toMatchObject({ applied: true, resourceIds: ['70'] });
    expect(own.sent.map(call => [call.path, call.operations, call.validateOnly])).toEqual([['userLists:mutate', [{ remove: LIST }], true], ['userLists:mutate', [{ remove: LIST }], false]]);
    await expect(setup({ user_list: [list({ readOnly: true })] }).use({}, 'google_delete_audience').preview()).rejects.toThrow('It cannot be deleted here');
  });
});
