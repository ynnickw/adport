import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { XAdsClient } from '../src/client.js';
import { XAdsProvider } from '../src/provider.js';

// Shapes follow https://docs.x.com/x-ads-api/campaign-management/reference.md, read on 2026-12-26. Answers are simulated.
type Row = Record<string, any>;
const ACCOUNT = '18ce54d4x5t', dirs: string[] = [];
const stamps = { created_at: '2026-06-03T21:38:07Z', updated_at: '2026-06-03T21:38:07Z', deleted: false };
const campaign: Row = { ...stamps, id: 'c1', name: 'Spring', budget_optimization: 'LINE_ITEM', reasons_not_servable: ['INCOMPLETE'], servable: false, purchase_order_number: 'PO-7', effective_status: 'UNKNOWN', daily_budget_amount_local_micro: 50_000_000, funding_instrument_id: 'lygyi', duration_in_days: null, standard_delivery: null, total_budget_amount_local_micro: null, entity_status: 'ACTIVE', frequency_cap: null, currency: 'EUR' };
const line: Row = {
  ...stamps, id: 'l1', campaign_id: 'c1', name: 'Readers', advertiser_user_id: '756201191646691328', placements: ['TWITTER_TIMELINE', 'TWITTER_SEARCH'], start_time: '2026-11-01T00:00:00Z', end_time: '2027-02-01T00:00:00Z', bid_amount_local_micro: 320_000, advertiser_domain: null, target_cpa_local_micro: null, primary_web_event_tag: null, goal: 'ENGAGEMENT', daily_budget_amount_local_micro: 10_000_000,
  product_type: 'PROMOTED_TWEETS', funding_instrument_id: 'lygyi', bid_strategy: 'MAX', duration_in_days: 7, standard_delivery: true, total_budget_amount_local_micro: null, objective: 'ENGAGEMENTS', entity_status: 'ACTIVE', automatic_tweet_promotion: null, frequency_cap: 3, android_app_store_identifier: null, categories: [], currency: 'EUR', pay_by: 'ENGAGEMENT', ios_app_store_identifier: null, creative_source: 'MANUAL',
};
const post: Row = { ...stamps, id: 'p1', line_item_id: 'l1', entity_status: 'ACTIVE', approval_status: 'ACCEPTED', tweet_id: '880290790664060928' };
const target = (type: string, value: string, operator = 'EQ', on = 'l1'): Row => ({ ...stamps, id: `t${value.toLowerCase().replace(/[^a-z0-9]/g, '')}`, line_item_id: on, targeting_type: type, targeting_value: value, operator_type: operator, name: value });
const tag: Row = { ...stamps, id: 'g1', line_item_id: 'l1', tracking_tag_type: 'IMPRESSION_TAG', tracking_tag_url: 'https://ad.example.com/i?a=1' };
const funding: Row = { id: 'lygyi', account_id: ACCOUNT, description: 'Card', currency: 'EUR', type: 'CREDIT_CARD', entity_status: 'ACTIVE', able_to_fund: true, deleted: false };

async function setup(change: Record<string, Row[]> = {}, failOn?: string) {
  const data: Record<string, Row[]> = { campaigns: [campaign], line_items: [line], promoted_tweets: [post], targeting_criteria: [target('BROAD_KEYWORD', 'books'), target('LOCATION', 'fc4e'), target('LANGUAGE', 'xx', 'NE')], tracking_tags: [tag], funding_instruments: [funding], ...change };
  const writes: Array<{ method: string; path: string; query: Row; body?: Row[] }> = []; let next = 0;
  const client = new XAdsClient({ consumerKey: 'inert-key', consumerSecret: 'inert-secret', accessToken: 'inert-token', accessTokenSecret: 'inert-token-secret' }, async (raw, init = {}) => {
    const url = new URL(String(raw)), batch = url.pathname.startsWith('/12/batch/'), [, kind = '', id] = url.pathname.replace('/batch', '').replace(`/12/accounts/${ACCOUNT}`, '').split('/'), query: Row = Object.fromEntries(url.searchParams);
    if (!url.pathname.includes(ACCOUNT)) return Response.json({ errors: [{ code: 'NOT_FOUND' }] }, { status: 404 });
    if (init.method === 'GET') {
      if (!kind) return Response.json({ data: { id: ACCOUNT, name: 'QA', timezone: 'UTC', approval_status: 'ACCEPTED', deleted: false } });
      if (id) { const row = data[kind]?.find(item => item.id === id && (!item.deleted || query.with_deleted === 'true')); return row ? Response.json({ data: row }) : Response.json({ errors: [{ code: 'NOT_FOUND' }] }, { status: 404 }); }
      return Response.json({ next_cursor: null, data: (data[kind] ?? []).filter(row => (!query.line_item_ids || query.line_item_ids.split(',').includes(row.line_item_id)) && (!query.campaign_ids || query.campaign_ids === row.campaign_id)) });
    }
    const body = init.body ? JSON.parse(String(init.body)) as Row[] : undefined; writes.push({ method: init.method!, path: `${batch ? 'batch/' : ''}${kind}${id ? `/${id}` : ''}`, query, ...(body ? { body } : {}) });
    if (kind === failOn) return Response.json({ errors: [{ code: 'INVALID_PARAMETER' }] }, { status: 400 });
    const row = (values: Row): Row => ({ ...stamps, id: `n${++next}`, ...values });
    if (body) return Response.json({ data: body.map(item => row(item.params)) });
    const numbers = Object.fromEntries(Object.entries(query).map(([key, value]) => [key, key.endsWith('_micro') ? Number(value) : key === 'placements' ? value.split(',') : value]));
    if (kind === 'campaigns') return Response.json({ data: { ...campaign, ...row(numbers) } });
    if (kind === 'line_items') return Response.json({ data: { ...line, ...row(numbers), ...(id ? { id } : {}) } });
    if (kind === 'promoted_tweets') return Response.json({ data: [row({ line_item_id: query.line_item_id, tweet_id: query.tweet_ids, entity_status: 'ACTIVE' })], total_count: 1 });
    return Response.json({ data: row({ ...query, entity_status: 'ACTIVE' }) });
  });
  const dir = await mkdtemp(join(tmpdir(), 'adport-x-copies-')); dirs.push(dir);
  const runtime = await createContext({ engine: new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit'))), providerModules: [{ provider: new XAdsProvider(client), tools: [] }] });
  const call = (tool: string, input: Row) => runtime.registry.call(tool, { provider: 'x', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>;
  return { call, writes, run: async (tool: string, input: Row) => { const pending = await call(tool, input); expect(writes).toEqual([]); return { preview: pending.preview as Row, ...await call(tool, { ...input, pending_operation_id: pending.pending_operation_id }) } as Row; } };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T10:00:00Z') }); });
afterEach(async () => { vi.useRealTimers(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

describe('X copies', () => {
  it('copies a campaign with its line items, targeting, tracking tags and posts', async () => {
    const own = await setup({ line_items: [line, { ...line, id: 'l2', name: 'Off', entity_status: 'PAUSED' }, { ...line, id: 'l3', deleted: true }] }), done = await own.run('campaign_duplicate', { campaign_id: 'c1', name: 'Test' });
    const query = { campaign_id: 'n1', entity_status: 'PAUSED', objective: 'ENGAGEMENTS', product_type: 'PROMOTED_TWEETS', placements: 'TWITTER_TIMELINE,TWITTER_SEARCH', bid_strategy: 'MAX', bid_amount_local_micro: '320000', daily_budget_amount_local_micro: '10000000', standard_delivery: 'true', goal: 'ENGAGEMENT', duration_in_days: '7', frequency_cap: '3', start_time: '2026-12-26T10:05:00.000Z', end_time: '2027-02-01T00:00:00Z' };
    expect(own.writes).toEqual([
      { method: 'POST', path: 'campaigns', query: { name: 'Test', entity_status: 'PAUSED', funding_instrument_id: 'lygyi', budget_optimization: 'LINE_ITEM', daily_budget_amount_local_micro: '50000000', purchase_order_number: 'PO-7' } },
      { method: 'POST', path: 'line_items', query: { ...query, name: 'Readers' } },
      { method: 'POST', path: 'batch/targeting_criteria', query: {}, body: [['LOCATION', 'fc4e', 'EQ'], ['BROAD_KEYWORD', 'books', 'EQ'], ['LANGUAGE', 'xx', 'NE']].map(([targeting_type, targeting_value, operator_type]) => ({ operation_type: 'Create', params: { line_item_id: 'n2', targeting_type, targeting_value, operator_type } })) },
      { method: 'POST', path: 'tracking_tags', query: { line_item_id: 'n2', tracking_tag_type: 'IMPRESSION_TAG', tracking_tag_url: 'https://ad.example.com/i?a=1' } },
      { method: 'PUT', path: 'line_items/n2', query: { entity_status: 'ACTIVE' } },
      { method: 'POST', path: 'promoted_tweets', query: { line_item_id: 'n2', tweet_ids: '880290790664060928' } },
      { method: 'POST', path: 'line_items', query: { ...query, name: 'Off' } },
    ]);
    expect(done.preview.budgetDeltas.map((item: Row) => [item.toMicros, item.currency])).toEqual([[50_000_000, 'EUR'], [10_000_000, 'EUR'], [320_000, 'EUR'], [10_000_000, 'EUR'], [320_000, 'EUR']]);
    expect(done.preview.review.notices.join(' ')).not.toContain('Not copied');
    expect(done.result.details).not.toHaveProperty('failed');
  });

  it('keeps a copied line item paused and takes new dates', async () => {
    const own = await setup();
    await own.run('ad_group_duplicate', { ad_group_id: 'l1', start_time: '2027-01-01T00:00:00Z', end_time: '2027-01-31T00:00:00Z' });
    expect(own.writes.map(({ method, path }) => `${method} ${path}`)).toEqual(['POST line_items', 'POST batch/targeting_criteria', 'POST tracking_tags', 'POST promoted_tweets']);
    expect(own.writes[0]!.query).toMatchObject({ name: 'Readers - Copy', entity_status: 'PAUSED', campaign_id: 'c1', start_time: '2027-01-01T00:00:00Z', end_time: '2027-01-31T00:00:00Z' });
  });

  it('lets X add the platform of an app and leaves out an automatic bid', async () => {
    const app = { ...line, objective: 'APP_INSTALLS', goal: 'APP_INSTALLS', pay_by: 'APP_CLICK', bid_strategy: 'AUTO', ios_app_store_identifier: '123' }, own = await setup({ line_items: [app], targeting_criteria: [target('PLATFORM', '0'), target('BROAD_KEYWORD', 'books'), target('PLATFORM', '0', 'EQ', 'n1')], tracking_tags: [] });
    const { preview } = await own.run('ad_group_duplicate', { ad_group_id: 'l1', include: 'nothing' });
    expect(own.writes[0]!.query).toMatchObject({ ios_app_store_identifier: '123', pay_by: 'APP_CLICK', bid_strategy: 'AUTO' });
    expect(own.writes[0]!.query).not.toHaveProperty('bid_amount_local_micro');
    expect(own.writes[1]!.body!.map(item => item.params.targeting_value)).toEqual(['books']);
    expect(preview.budgetDeltas).toHaveLength(1);
  });

  it('copies promoted accounts, media ads and pre-roll settings', async () => {
    const followers = await setup({ line_items: [{ ...line, product_type: 'PROMOTED_ACCOUNT', objective: 'FOLLOWERS' }], promoted_accounts: [{ ...stamps, id: 'u1', line_item_id: 'l1', user_id: '756201191646691328', entity_status: 'ACTIVE' }], promoted_tweets: [], targeting_criteria: [], tracking_tags: [] });
    await followers.run('ad_group_duplicate', { ad_group_id: 'l1' });
    expect(followers.writes[1]).toEqual({ method: 'POST', path: 'promoted_accounts', query: { line_item_id: 'n1', user_id: '756201191646691328' } });
    const preroll = await setup({
      line_items: [{ ...line, product_type: 'MEDIA', objective: 'PREROLL_VIEWS' }], targeting_criteria: [], tracking_tags: [], media_creatives: [{ ...stamps, id: 'm1', line_item_id: 'l1', account_media_id: '10miy', creative_type: 'PREROLL', landing_url: 'https://ignored.example.com', entity_status: 'ACTIVE' }],
      preroll_call_to_actions: [{ ...stamps, id: 'b1', line_item_id: 'l1', call_to_action: 'SHOP', call_to_action_url: 'https://example.com' }], line_item_curated_categories: [{ ...stamps, id: '1', line_item_id: 'l1', curated_category_id: '7op' }, { ...stamps, id: '2', line_item_id: 'other', curated_category_id: '8op' }],
    });
    const { preview } = await preroll.run('ad_group_duplicate', { ad_group_id: 'l1' });
    expect(preroll.writes.slice(1).map(({ path, query }) => ({ path, query }))).toEqual([
      { path: 'line_item_curated_categories', query: { line_item_id: 'n1', curated_category_id: '7op' } }, { path: 'preroll_call_to_actions', query: { line_item_id: 'n1', call_to_action: 'SHOP', call_to_action_url: 'https://example.com' } },
      { path: 'media_creatives', query: { line_item_id: 'n1', account_media_id: '10miy' } },
    ]);
    expect(preview.review.notices).toContain('Not copied: advertiser user id of line item "Readers".');
  });

  it('copies a post only into another paused line item', async () => {
    const lines = (status: string) => ({ line_items: [line, { ...line, id: 'l2', name: 'Second', entity_status: status }] }), own = await setup(lines('PAUSED')), input = { ad_id: 'p1', ad_group_id: 'l1' };
    const { preview } = await own.run('ad_duplicate', { ...input, to_ad_group_id: 'l2' });
    expect(own.writes).toEqual([{ method: 'POST', path: 'promoted_tweets', query: { line_item_id: 'l2', tweet_ids: '880290790664060928' } }]);
    expect(preview.review.notices).toContain('X has no paused posts and keeps no name for them. The copy starts when you turn on line item "Second".');
    for (const [data, extra, message] of [[lines('PAUSED'), {}, 'does not take the same post twice'], [lines('ACTIVE'), { to_ad_group_id: 'l2' }, 'is on, and X has no paused posts'], [{ ...lines('PAUSED'), promoted_tweets: [post, { ...post, id: 'p2', line_item_id: 'l2' }] }, { to_ad_group_id: 'l2' }, 'already promotes this post'], [lines('PAUSED'), { ad_group_id: 'l2', to_ad_group_id: 'l2' }, 'is not in line item l2']] as const) {
      const other = await setup(data as Record<string, Row[]>); await expect(other.call('ad_duplicate', { ...input, ...extra })).rejects.toThrow(message); expect(other.writes).toEqual([]);
    }
  });

  it('names what stays behind', async () => {
    const own = await setup({ line_items: [{ ...line, end_time: null, target_cpa_local_micro: 5_000_000 }], scheduled_promoted_tweets: [{ ...stamps, id: 's1', line_item_id: 'l1', scheduled_tweet_id: '1', tweet_id: null }] });
    const { preview } = await own.call('campaign_duplicate', { campaign_id: 'c1', name: 'A' });
    expect(preview.review.notices).toEqual(expect.arrayContaining(['Not copied: target cpa local micro of line item "Readers".', 'Not copied: 1 scheduled post of line item "Readers" that X has not published yet.', 'No end is set on line item "Readers", and X asks for one on new line items. Pass end_time if X refuses the copy.']));
  });

  it.each<[string, Row, Row, string]>([
    ['ad_group_duplicate', {}, { ad_group_id: 'l1', end_time: null }, 'line item "Readers" needs an end on X'],
    ['campaign_duplicate', {}, { campaign_id: 'c1', name: 'A', end_time: null }, 'line item "Readers" needs an end on X'],
    ['campaign_duplicate', {}, { campaign_id: 'c1', name: 'a'.repeat(256) }, 'the name of campaign "Spring" is too long'],
    ['ad_group_duplicate', { line_items: [{ ...line, name: 'a'.repeat(250) }] }, { ad_group_id: 'l1' }, 'is too long'],
    ['campaign_duplicate', { funding_instruments: [{ ...funding, able_to_fund: false }] }, { campaign_id: 'c1', name: 'A' }, 'can no longer pay for a new campaign'],
  ])('refuses in the preview what X would refuse: %s %#', async (tool, data, input, message) => {
    const own = await setup(data);
    await expect(own.call(tool, input)).rejects.toThrow(message);
    expect(own.writes).toEqual([]);
  });

  it('says which line item lacks its targeting', async () => {
    const own = await setup({}, 'targeting_criteria'), { result } = await own.run('campaign_duplicate', { campaign_id: 'c1', name: 'A' });
    expect(result.details.failed[0].message).toContain('line item n2 was created and is paused, but its targeting and everything after it are missing');
    expect(own.writes.some(({ method }) => method === 'PUT')).toBe(false);
  });

  it.each<[string, Record<string, Row[]>, string, Row, string]>([
    ['another account', {}, 'campaign_duplicate', { account_id: 'other1', campaign_id: 'c1', name: 'A' }, 'HTTP 404'],
    ['a deleted campaign', { campaigns: [{ ...campaign, deleted: true }] }, 'campaign_duplicate', { campaign_id: 'c1', name: 'A' }, 'is deleted'],
    ['a draft line item', { line_items: [{ ...line, entity_status: 'DRAFT' }] }, 'ad_group_duplicate', { ad_group_id: 'l1' }, 'is a draft'],
    ['a deleted post', { promoted_tweets: [{ ...post, deleted: true }] }, 'ad_duplicate', { ad_id: 'p1', ad_group_id: 'l1' }, 'is deleted'],
    ['an old objective', { line_items: [{ ...line, objective: 'CUSTOM' }] }, 'campaign_duplicate', { campaign_id: 'c1', name: 'A' }, 'no longer accepts'],
    ['a campaign with another objective', { campaigns: [campaign, { ...campaign, id: 'c2', name: 'Other' }], line_items: [line, { ...line, id: 'l9', campaign_id: 'c2', objective: 'REACH' }] }, 'ad_group_duplicate', { ad_group_id: 'l1', to_campaign_id: 'c2' }, 'need the same objective'],
  ])('refuses %s before approval', async (_name, data, tool, input, message) => {
    const own = await setup(data); await expect(own.call(tool, input)).rejects.toThrow(message); expect(own.writes).toEqual([]);
  });
});
