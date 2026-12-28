import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MetaGraphClient } from '../src/client.js';
import { MetaAdsProvider } from '../src/provider.js';
import { metaTools } from '../src/tools.js';

// Event shapes, filters and paging: 344 events of a live ad account read on 2026-12-23. Names and IDs are replaced.
type Row = Record<string, unknown>;
const account = '1234';
const event = (type: string, title: string, objectType: string, id: string, extra: unknown, more: Row = {}): Row => ({ event_type: type, translated_event_type: title, event_time: '2026-12-23T04:59:52+0000', actor_id: '77', actor_name: 'Kim Example', application_name: 'Power Editor',
  object_id: id, object_name: `Object ${id}`, object_type: objectType, extra_data: typeof extra === 'string' ? extra : JSON.stringify(extra), ...more });
const paused = event('update_ad_run_status', 'Ad status updated', 'ADGROUP', '10', '{"old_value":"Active","new_value":"Inactive","campaign_id":120254354558540392,"run_status":{"old_value":1,"new_value":8},"type":"run_status"}');

function setup(events: Row[], options: { page?: number } = {}) {
  const calls: Array<{ path: string; query: Record<string, string> }> = [];
  const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), path = url.pathname.replace('/v26.0/', ''), query = Object.fromEntries(url.searchParams);
    if (init.method !== 'GET') throw new Error('Only reads are expected');
    calls.push({ path, query });
    if (path === `act_${account}`) return Response.json({ timezone_name: 'Europe/Berlin' });
    if (path === '20/adsets') return Response.json({ data: [{ id: '30' }, { id: '120254354558540392' }] });
    if (path !== `act_${account}/activities`) throw new Error(`Unexpected call ${path}`);
    const size = options.page ?? 200, from = Number(query.after ?? 0), data = events.slice(from, from + size), more = from + size < events.length;
    return Response.json({ data, paging: { cursors: { after: String(from + size) }, ...(more ? { next: `https://graph.facebook.com/v26.0/act_${account}/activities?after=${from + size}` } : {}) } });
  }) as typeof fetch)), tool = metaTools(provider).find(item => item.name === 'meta_change_history')!;
  const run = async (input: Row = {}) => { const result = await tool.handler(tool.input.parse({ account_id: account, ...input }) as never, {} as never); expect(tool.output!.safeParse(result).success).toBe(true); return result as { changes: Row[]; next_cursor?: string } & Row; };
  return { calls, run, tool, asked: () => calls.filter(call => call.path.endsWith('/activities')).map(call => call.query) };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('Meta change history', () => {
  it('names the person, the app, the object and both values', async () => {
    const own = setup([paused]), result = await own.run();
    expect(result).toEqual({ time_zone: 'Europe/Berlin', since: '2026-12-16 11:00', until: '2026-12-23 11:00', truncated: false, changes: [
      { time: '2026-12-23 05:59', by: 'Kim Example', with: 'Ads Manager', change: 'Ad status updated', object: 'ad', id: '10', name: 'Object 10', before: 'Active', after: 'Paused' }] });
    expect(own.asked()).toEqual([expect.objectContaining({ since: String(Date.UTC(2026, 11, 16, 10) / 1000), until: String(Date.UTC(2026, 11, 23, 10) / 1000), limit: '200' })]);
  });

  it.each<[string, Row, Row]>([
    ['budget', event('update_ad_set_budget', 'Ad set budget updated', 'CAMPAIGN', '30', { old_value: { type: 'payment_amount', currency: 'EUR', old_value: 3500, additional_type: 'status_string', additional_value: '' }, new_value: { type: 'payment_amount', currency: 'EUR', new_value: 1500, additional_type: 'status_string', additional_value: 'Lifetime budget' }, type: 'composite_data' }), { object: 'ad set', before: '35.00 EUR', after: '15.00 EUR lifetime budget' }],
    ['budget in a currency without a minor unit', event('create_campaign_group', 'Campaign created', 'CAMPAIGN_GROUP', '20', { new_value: { type: 'payment_amount', currency: 'JPY', new_value: 3000, additional_value: 'Per day' }, type: 'composite_data' }), { object: 'campaign', after: '3000 JPY per day' }],
    ['targeting, only what differs', event('update_ad_set_target_spec', 'Ad set targeting updated', 'CAMPAIGN', '30', { old_value: [{ content: 'Location:', children: ['United States'] }, { content: 'Age:', children: ['18 - 34'] }], new_value: [{ content: 'Location:', children: ['Australia', 'United States'] }, { content: 'Age:', children: ['18 - 34'] }], type: 'targets_spec' }), { before: 'Location: United States', after: 'Location: Australia, United States' }],
    ['dates', event('update_ad_set_duration', 'Ad set schedule updated', 'CAMPAIGN', '30', { old_value: { time_start: 'Jun 1, 2027, 8:00 AM', time_stop: 'Jun 20, 2027, 8:00 PM' }, new_value: { time_start: 'Jun 1, 2027, 8:00 AM' }, type: 'duration' }), { before: 'Jun 1, 2027, 8:00 AM to Jun 20, 2027, 8:00 PM', after: 'Jun 1, 2027, 8:00 AM to no end date' }],
    ['bid with a cap', event('update_ad_set_bid_strategy', 'Ad set bid strategy updated', 'CAMPAIGN', '30', { old_value: 'LOWEST_COST_BID_STRATEGY', new_value: 'COST_CAP', additional_value: { old_value: null, new_value: 850, currency: 'EUR', type: 'payment_amount' }, type: 'bid_type' }), { before: 'Lowest cost bid strategy', after: 'Cost cap, 8.50 EUR' }],
    ['bid cap of the same strategy', event('update_ad_set_bid_strategy', 'Ad set bid strategy updated', 'CAMPAIGN', '30', { old_value: 'COST_CAP', new_value: 'COST_CAP', additional_value: { old_value: 500, new_value: 850, currency: 'EUR', type: 'payment_amount' }, type: 'bid_type' }), { before: 'Cost cap, 5.00 EUR', after: 'Cost cap, 8.50 EUR' }],
    ['text that contains IDs and quotes', event('update_ad_set_name', 'Ad set name updated', 'CAMPAIGN', '30', '{"old_value":"A","new_value":"\\"Included\\": 120210000000000001, 120210000000000002, end","campaign_id":120254354558540392}'), { before: 'A', after: '"Included": 120210000000000001, 120210000000000002, end' }],
    ['name in capitals', event('update_campaign_name', 'Campaign name updated', 'CAMPAIGN_GROUP', '20', { old_value: 'SUMMER_SALE', new_value: 'WINTER_SALE' }), { before: 'SUMMER_SALE', after: 'WINTER_SALE' }],
    ['creative, without links and IDs', event('update_ad_creative', 'Ad updated', 'ADGROUP', '10', { old_value: ['https://scontent.xx.fbcdn.net/a.jpg?token=1', 'Old headline', 'Same text', '1839220370759242'], new_value: ['https://scontent.xx.fbcdn.net/b.jpg?token=2', 'New headline', 'Same text', '2077180872921355'] }), { before: 'Old headline', after: 'New headline' }],
    ['role', event('ad_account_add_user_to_role', 'Person added to account', '', '', { user_name: '', user_id: 1122066914087663, new_value: 'Ad account admin', type: 'user_role' }, { object_id: undefined, object_name: undefined, object_type: undefined }), { after: '1122066914087663, Ad account admin' }],
    ['event without details', event('create_ad', 'Ad created', 'ADGROUP', '10', 'not json', { application_name: '' }), { change: 'Ad created' }],
  ])('makes a %s change readable', async (_name, row, expected) => {
    const [change] = (await setup([row]).run()).changes;
    expect(change).toMatchObject(expected);
    for (const side of ['before', 'after']) if (!(side in expected)) expect(change).not.toHaveProperty(side);
    expect(JSON.stringify(change)).not.toMatch(/https:|token/);
  });

  it('hides what Meta does itself, and says how much', async () => {
    const billed = event('ad_account_billing_charge', 'Account billed', 'ACCOUNT', account, { currency: 'EUR', new_value: 1099, type: 'payment_amount' }, { actor_id: '0', actor_name: 'Meta', application_name: undefined }), { run } = setup([billed, paused]);
    expect(await run()).toMatchObject({ automatic_hidden: 1, changes: [{ id: '10' }] });
    const all = await run({ include_automatic: true });
    expect(all).not.toHaveProperty('automatic_hidden');
    expect(all.changes[0]).toEqual({ time: '2026-12-23 05:59', by: 'Meta', change: 'Account billed', object: 'account', id: account, name: `Object ${account}`, after: '10.99 EUR' });
  });

  it('reads whole days in the time zone of the account, also when the clocks change', async () => {
    const own = setup([]);
    await own.run({ since: '2026-10-25', until: '2026-10-25' });
    expect(own.asked()[0]).toMatchObject({ since: String(Date.UTC(2026, 9, 24, 22) / 1000), until: String(Date.UTC(2026, 9, 25, 23) / 1000) });
    await expect(own.run({ since: '2026-12-24' })).rejects.toThrow('since must be before until');
    await expect(own.run({ since: '2026-12-02', until: '2026-12-01' })).rejects.toThrow('since must be before until');
  });

  it('widens a campaign to its ad sets and their ads, and passes Meta its own filters', async () => {
    const other = event('update_ad_set_name', 'Ad set name updated', 'CAMPAIGN', '99', { old_value: 'A', new_value: 'B', type: 'name' }), inside = event('update_ad_set_name', 'Ad set name updated', 'CAMPAIGN', '30', { old_value: 'A', new_value: 'B', type: 'name' }), own = setup([other, inside, paused]);
    expect((await own.run({ campaign_id: '20' })).changes.map(change => change.id)).toEqual(['30', '10']);
    // Meta refuses the whole request when it also asks for deleted ad sets.
    expect(own.calls.find(call => call.path === '20/adsets')!.query.effective_status).not.toContain('DELETED');
    expect((await own.run({ ad_set_id: '120254354558540392' })).changes.map(change => change.id)).toEqual(['10']);
    await own.run({ ad_id: '10', kind: 'budget' });
    expect(own.asked().at(-1)).toMatchObject({ oid: '10', category: 'BUDGET' });
    expect(own.tool.input.safeParse({ account_id: account, ad_id: '10', campaign_id: '20' }).success).toBe(false);
  });

  it('continues exactly where the last page stopped, also when new changes arrive', async () => {
    const rows = Array.from({ length: 11 }, (_, index) => ({ ...paused, object_id: String(index) })), own = setup(rows, { page: 4 }), seen: unknown[] = [];
    let cursor: string | undefined;
    do {
      const page = await own.run({ limit: 3, ...(cursor ? { cursor } : {}) });
      expect(page.truncated).toBe(Boolean(page.next_cursor));
      seen.push(...page.changes.map(change => change.id)); cursor = page.next_cursor;
      vi.setSystemTime(Date.now() + 60_000);
    } while (cursor);
    expect(seen).toEqual(rows.map(row => row.object_id));
    expect(new Set(own.asked().map(query => `${query.since}-${query.until}`)).size).toBe(1);
    await expect(own.run({ cursor: 'foreign' })).rejects.toThrow('does not belong to meta_change_history');
  });
});
