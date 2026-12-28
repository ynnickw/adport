import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OpenAIAdsClient } from '../src/client.js';
import { OpenAIAdsProvider } from '../src/provider.js';
import { openaiTools } from '../src/tools.js';

// Entry shapes: 33 entries of a live ad account read on 2026-12-26. Names and IDs are replaced.
type Row = Record<string, unknown>;
const unchanged = { description: null, start_time: null, bidding_config: null, status: null, name: null };
const entry = (id: string, type: string, changes: Row, more: Row = {}): Row => ({ id, actor_id: 'user-kim', actor_type: 'sofa', campaign_id: 'cmpn_1', ad_group_id: null, audit_log_type: type, changes: { ...unchanged, ...changes, obj_type: 'Campaign' }, hierarchy_info: { obj_type: 'Campaign' }, item_name: 'Spring', obj_id: 'cmpn_1', obj_type: 'Campaign', ts: Date.UTC(2026, 11, 25, 14, 48) / 1000, ...more });
const budget = entry('a1', 'update_campaign', { daily_budget_micros: { before: 15_000_000, after: 16_000_000 } });

function setup(entries: Row[]) {
  const asked: Array<Record<string, string>> = [];
  const provider = new OpenAIAdsProvider(new OpenAIAdsClient({ apiKey: 'test' }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), query = Object.fromEntries(url.searchParams);
    expect(init.method).toBe('GET');
    if (url.pathname === '/v1/ad_account') return Response.json({ id: 'adacct_1', name: 'Example', currency_code: 'EUR', timezone: 'Europe/Berlin', status: 'active' });
    expect(url.pathname).toBe('/v1/audit_logs');
    asked.push(query);
    const from = query.after ? entries.findIndex(row => row.id === query.after) + 1 : 0, data = entries.slice(from, from + Number(query.limit));
    return Response.json({ data, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null, has_more: from + data.length < entries.length });
  }) as typeof fetch)), tool = openaiTools(provider).find(item => item.name === 'openai_change_history')!;
  const run = async (input: Row = {}) => { const result = await tool.handler(tool.input.parse({ account_id: 'adacct_1', ...input }) as never, {} as never); expect(tool.output!.safeParse(result).success).toBe(true); return result as { changes: Row[]; next_cursor?: string } & Row; };
  return { asked, run, tool };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

it('shows the time, the object and both values', async () => {
  const own = setup([budget]);
  expect(await own.run()).toEqual({ time_zone: 'Europe/Berlin', since: '2026-12-19 11:00', until: '2026-12-26 11:00', truncated: false, changes: [
    { time: '2026-12-25 15:48', by: 'user-kim', object: 'campaign', change: 'Campaign changed: daily budget', before: '15.00 EUR', after: '16.00 EUR', id: 'cmpn_1', name: 'Spring' }] });
  expect(own.asked).toEqual([{ order: 'desc', start_time: String(Date.UTC(2026, 11, 19, 10) / 1000), end_time: String(Date.UTC(2026, 11, 26, 10) / 1000), limit: '50' }]);
});

it.each<[string, Row, Row]>([
  ['campaign status', entry('b', 'update_campaign', { status: { before: { status: 'paused' }, after: { status: 'active' } } }), { change: 'Campaign changed: status', before: 'paused', after: 'active' }],
  ['pause without values', entry('b', 'pause_ad', {}), { change: 'Ad paused', before: undefined, after: undefined }],
  ['archive, which says it all', entry('b', 'archive_ad', { status: { before: { type: 'paused' }, after: { type: 'archived' } } }), { change: 'Ad archived', before: undefined, after: undefined }],
  ['end date that was removed', entry('b', 'update_campaign', { end_time: { before: '2027-01-31T22:59:00Z', after: null } }), { change: 'Campaign changed: end time', before: '2027-01-31 23:59', after: undefined }],
  ['new ad group', entry('b', 'create_ad_group', { name: { before: null, after: 'Reach' }, context_hints: { before: null, after: [] }, bidding_config: { before: null, after: { billing_event_type: 'impression', custom_audience_bid_multipliers: [], max_bid: { amount: 60_000 }, strategy: { type: 'fixed_bid' } } } }),
    { change: 'Ad group created', object: 'ad group', after: 'bidding config: billing event type impression, max bid amount 0.06 EUR, strategy type fixed_bid; name: Reach' }],
  ['bid, only what differs', entry('b', 'update_ad_group', { bidding_config: { before: { billing_event_type: 'click', max_bid: { amount: 1_000_000 } }, after: { billing_event_type: 'click', max_bid: { amount: 1_500_000 } } } }), { change: 'Ad group changed: bidding config', before: 'max bid amount 1.00 EUR', after: 'max bid amount 1.50 EUR' }],
  ['places', entry('b', 'update_campaign', { geographic_targeting: { before: { scope: 'geo_criteria_only', criteria: [{ all_values: true, kind: 'country', op: 'in', location_ids: [] }] }, after: { scope: 'geo_criteria_only', criteria: [{ all_values: true, kind: 'country', op: 'in', location_ids: [] }, { all_values: false, kind: 'location', op: 'in', location_ids: [1000056] }] } } }), { before: 'everywhere', after: 'location 1000056' }],
  ['key', entry('b', 'create_conversion_api_key', { name: { before: null, after: 'Shop' } }, { obj_type: 'ConversionApiKey' }), { change: 'Conversion API key created', after: 'name: Shop' }],
])('makes a %s readable', async (_name, row, expected) => { expect((await setup([row]).run()).changes[0]).toMatchObject(Object.fromEntries(Object.entries(expected).filter(([, value]) => value !== undefined))); for (const [key, value] of Object.entries(expected)) if (value === undefined) expect((await setup([row]).run()).changes[0]).not.toHaveProperty(key); });

it('passes OpenAI its own filters and allows one', async () => {
  const own = setup([budget]);
  await own.run({ campaign_id: 'cmpn_1', since: '2026-10-25', until: '2026-10-25' });
  expect(own.asked[0]).toMatchObject({ campaign_id: 'cmpn_1', start_time: String(Date.UTC(2026, 9, 24, 22) / 1000), end_time: String(Date.UTC(2026, 9, 25, 23) / 1000) });
  expect(own.tool.input.safeParse({ account_id: 'adacct_1', campaign_id: 'cmpn_1', ad_id: 'ad_1' }).success).toBe(false);
  await expect(own.run({ since: '2027-01-01' })).rejects.toThrow('since must be before until');
});

it('reads on where the last page stopped, with the same end', async () => {
  const own = setup(Array.from({ length: 240 }, (_, index) => ({ ...budget, id: `log${index}`, obj_id: String(index) }))), first = await own.run({ limit: 150 });
  expect(own.asked.map(query => query.limit)).toEqual(['100', '50']);
  expect(first).toMatchObject({ truncated: true, next_cursor: `${Date.UTC(2026, 11, 26, 10) / 1000}.log149` });
  vi.setSystemTime(Date.now() + 60_000);
  const second = await own.run({ limit: 150, cursor: first.next_cursor });
  expect(own.asked.at(-1)).toMatchObject({ after: 'log149', end_time: own.asked[0]!.end_time });
  expect([...first.changes, ...second.changes].map(change => change.id)).toEqual(Array.from({ length: 240 }, (_, index) => String(index)));
  expect(second.truncated).toBe(false);
  await expect(own.run({ cursor: 'other' })).rejects.toThrow('does not belong to openai_change_history');
});
