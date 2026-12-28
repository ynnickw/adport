import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RedditAdsClient, REDDIT_TOKEN_URL } from '../src/client.js';
import { RedditAdsProvider } from '../src/provider.js';
import { redditTools } from '../src/tools.js';

// Request and response shapes: Ads API v3 schema of POST ad_accounts/{id}/history, read on 2026-12-26.
type Row = Record<string, unknown>;
const row = (field: string, before: string | null, after: string | null, change: Row = {}, cause: Row = {}): Row => ({
  cause: { member_id: 't2_1', reddit_username: 'kim_ads', email: 'kim@example.com', fullname: 'Kim Example', partner_business_name: null, changed_at: '2026-12-25T14:48:00Z', ...cause },
  change: { field_name: field, before_value: before, after_value: after, entity_id: '10', entity_name: 'Spring', entity_type: 'AD_GROUP', ...change },
});

function setup(pages: Row[][], account: Row = { currency: 'EUR', time_zone_id: 'Europe/Berlin' }) {
  const calls: Array<{ url: URL; method?: string; body: Row }> = [];
  const provider = new RedditAdsProvider(new RedditAdsClient({ clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh', userAgent: 'test' }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    if (String(raw) === REDDIT_TOKEN_URL) return Response.json({ access_token: 'token', expires_in: 3600 });
    const url = new URL(String(raw));
    if (url.pathname === '/api/v3/ad_accounts/t2_a') return Response.json({ data: { id: 't2_a', ...account } });
    expect(url.pathname).toBe('/api/v3/ad_accounts/t2_a/history');
    calls.push({ url, method: init.method, body: JSON.parse(String(init.body)) as Row });
    const index = Number(url.searchParams.get('page.token') ?? 0);
    return Response.json({ data: pages[index] ?? [], pagination: { next_url: index + 1 < pages.length ? `https://ads-api.reddit.com/api/v3/ad_accounts/t2_a/history?page.token=${index + 1}&page.size=2` : null } });
  }) as typeof fetch)), tool = redditTools(provider).find(item => item.name === 'reddit_change_history')!;
  const run = async (input: Row = {}) => { const result = await tool.handler(tool.input.parse({ account_id: 't2_a', ...input }) as never, {} as never); expect(tool.output!.safeParse(result).success).toBe(true); return result as { changes: Row[]; next_cursor?: string } & Row; };
  return { calls, run, tool };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

it('names the person, the object and both values', async () => {
  const own = setup([[row('goal_value', '15000000', '16500000')]]);
  expect(await own.run()).toEqual({ time_zone: 'Europe/Berlin', since: '2026-12-19 11:00', until: '2026-12-26 11:00', truncated: false, changes: [
    { time: '2026-12-25 15:48', by: 'Kim Example', object: 'ad group', change: 'Ad group changed: goal value', before: '15.00 EUR', after: '16.50 EUR', id: '10', name: 'Spring' }] });
  expect(own.calls).toMatchObject([{ method: 'POST', body: { data: { start_time: '2026-12-19T10:00:00Z', end_time: '2026-12-26T10:00:00Z' } } }]);
  expect(own.calls[0]!.url.search).toBe('?page.size=50');
  expect(Object.keys(own.calls[0]!.body.data as Row)).toEqual(['start_time', 'end_time']);
});

it('makes settings readable and keeps codes that people typed', async () => {
  const { changes } = await setup([[row('bid_strategy', 'BIDLESS', 'MANUAL_BIDDING'), row('promo_code', 'SPRING_10', 'SUMMERSALE')]]).run();
  expect(changes).toMatchObject([{ before: 'bid strategy: Bidless; promo code: SPRING_10', after: 'bid strategy: Manual bidding; promo code: SUMMERSALE' }]);
});

it('puts settings that were saved together on one line', async () => {
  const { changes } = await setup([[
    row('configured_status', 'ACTIVE', 'PAUSED'), row('end_time', null, '2027-01-31T22:59:00Z'), row('configured_status', 'PAUSED', 'ACTIVE', { entity_id: '11', entity_name: null }, { fullname: null }),
    row('name', null, 'New', { entity_id: '12', entity_type: 'CAMPAIGN' }), row('targeting', '{"geolocations":["US"],"devices":[{"type":"MOBILE"}]}', '{"geolocations":["US","CA"],"devices":[{"type":"MOBILE"}]}', { entity_id: '13' }),
  ]]).run();
  expect(changes).toEqual([
    { time: '2026-12-25 15:48', by: 'Kim Example', object: 'ad group', change: 'Ad group changed: configured status, end time', before: 'configured status: Active', after: 'configured status: Paused; end time: 2027-01-31 23:59', id: '10', name: 'Spring' },
    { time: '2026-12-25 15:48', by: 'kim_ads', object: 'ad group', change: 'Ad group changed: configured status', before: 'Paused', after: 'Active', id: '11' },
    expect.objectContaining({ object: 'campaign', change: 'Campaign created', after: 'name: New' }),
    expect.objectContaining({ change: 'Ad group changed: targeting', before: 'geolocations US', after: 'geolocations US, CA' }),
  ]);
});

it('passes Reddit its own filters, and shows UTC when the account has no time zone', async () => {
  const own = setup([[]], {});
  expect(await own.run({ campaign_id: '20', kind: 'budget', since: '2026-12-01', until: '2026-12-02' })).toMatchObject({ time_zone: 'UTC', changes: [] });
  expect(own.calls[0]!.body).toEqual({ data: { start_time: '2026-12-01T00:00:00Z', end_time: '2026-12-03T00:00:00Z', change_types: ['BUDGET'], entity_id_filters: [{ entity_ids: ['20'], entity_type: 'CAMPAIGN', include_child_entities: true }] } });
  expect(own.tool.input.safeParse({ account_id: 't2_a', campaign_id: '1', ad_id: '2' }).success).toBe(false);
});

it('follows the address of the next page with the same period', async () => {
  const own = setup([[row('name', 'A', 'B')], [row('name', 'B', 'C')]]), first = await own.run({ limit: 2 });
  expect(first.truncated).toBe(true);
  vi.setSystemTime(Date.now() + 60_000);
  expect(await own.run({ limit: 2, cursor: first.next_cursor })).toMatchObject({ truncated: false, changes: [{ before: 'B', after: 'C' }] });
  expect(own.calls[1]!.url.search).toBe('?page.token=1&page.size=2');
  expect(own.calls[1]!.body).toEqual(own.calls[0]!.body);
  await expect(own.run({ cursor: '1798279200.abc' })).rejects.toThrow('does not belong to reddit_change_history');
});
