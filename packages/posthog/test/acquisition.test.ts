import { expect, it, vi } from 'vitest';
import { createContext } from '@adport/core';
import { PostHogClient, PostHogProvider } from '../src/index.js';

// Query API shapes verified 2026-12 against https://posthog.com/docs/api/queries (POST /api/projects/:id/query/,
// HogQLQuery with `values` placeholders, HogQLQueryResponse {results, columns, types, hasMore}),
// https://posthog.com/docs/sql/expressions (date literals in the project timezone) and https://posthog.com/docs/data/sessions
// ($start_timestamp and $entry_utm_* / $entry_pathname columns). All values below are synthetic.
const settings = (extra: Record<string, unknown> = {}) => ({
  id: 2, project_id: 2, name: 'Brand', timezone: 'America/New_York', base_currency: 'USD',
  revenue_analytics_config: { base_currency: 'USD', events: [], filter_test_accounts: false },
  marketing_analytics_config: { conversion_goals: [] }, ...extra,
});
const definitions = { count: 1, next: null, previous: null, results: [{ id: '0190f0f0-0000-7000-8000-000000000101', name: "sign'up" }] };
const actions = { count: 1, results: [{ id: 11, name: 'Purchase', deleted: false, steps: [{ event: 'purchase' }] }] };
const columns = ['source', 'medium', 'campaign', 'attributed', 'sessions', 'conversions', 'goal_0', 'goal_1', 'revenue', 'revenue_mismatch'];
const results = [
  ['google', 'cpc', 'winter', 1, 40, 5, 3, 2, 0, 0],
  ['newsletter', 'email', 'launch', 1, 12, 0, 0, 0, 0, 0],
  [null, null, null, 1, 30, 1, 1, 0, 0, 0],
  [null, null, null, 0, 0, 2, 0, 2, 0, 0],
];
async function fixture(project = settings(), rows: unknown[][] = results, cols = columns) {
  const send = vi.fn(async (url: string, init: { method: string; body?: string }) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/projects/2/') return Response.json(project);
    if (pathname === '/api/projects/2/actions/') return Response.json(actions);
    if (pathname === '/api/projects/2/event_definitions/') return Response.json(definitions);
    if (pathname === '/api/projects/2/query/' && init.method === 'POST')
      return Response.json({ results: rows, columns: cols, types: [], hasMore: false, limit: 10001, offset: 0, is_cached: false });
    return Response.json({ type: 'invalid_request', code: 'not_found', detail: 'Not found.' }, { status: 404 });
  });
  const provider = new PostHogProvider(new PostHogClient({ host: 'us', personalApiKey: 'phx_test', projectIds: ['2'] }, send as typeof fetch));
  const rt = await createContext({ providerModules: [{ provider, tools: [] }] });
  const body = () => JSON.parse(send.mock.calls.find(([url]) => url.endsWith('/query/'))![1].body!) as { query: { kind: string; query: string; values: Record<string, unknown> }; name: string };
  return { send, body, call: (name: string, args: object) => rt.registry.call(name, args, rt.ctx) };
}
const query = { provider: 'posthog', account_id: '2', start_date: '2026-11-01', end_date: '2026-11-07' };

it('counts selected goals per session acquisition group, keeps zero-conversion groups and lists unattributed conversions last', async () => {
  const { call, body } = await fixture();
  const report = await call('analytics_acquisition_report', { ...query, goal_ids: ["event:sign'up", 'action:11'], limit: 2 }) as Record<string, unknown>;
  expect(report).toMatchObject({ provider: 'posthog', account_id: '2', next_cursor: '2', currency: null,
    date_range: { start: '2026-11-01', end: '2026-11-07', timezone: 'America/New_York' },
    rows: [
      { dimensions: { source: 'google', medium: 'cpc', campaign: 'winter' }, metrics: { sessions: 40, conversions: 5, revenue: null }, goal_counts: { "event:sign'up": 3, 'action:11': 2 } },
      { dimensions: { source: 'newsletter', medium: 'email', campaign: 'launch' }, metrics: { sessions: 12, conversions: 0, revenue: null }, goal_counts: { "event:sign'up": 0, 'action:11': 0 } },
    ] });
  expect(report.revenue_basis).toMatch(/^Unavailable/);
  expect(report.notes).toEqual(expect.arrayContaining([expect.stringMatching(/revenue/i), expect.stringMatching(/without a linked session/)]));
  const sent = body();
  expect(sent).toMatchObject({ name: 'adport acquisition report', query: { kind: 'HogQLQuery',
    values: { start_date: '2026-11-01', end_date: '2026-11-07', timezone: 'America/New_York', goal_0: "sign'up", goal_1: 11 } } });
  // User input reaches PostHog only through placeholders.
  expect(sent.query.query).not.toContain("sign'up"); expect(sent.query.query).not.toContain('2026-11');
  expect(sent.query.query).toContain('event = {goal_0}'); expect(sent.query.query).toContain('matchesAction({goal_1})');
  expect(sent.query.query).toContain('FROM sessions WHERE'); expect(sent.query.query).toContain('$entry_utm_campaign');
  expect(sent.query.query).toContain('toDate(toTimeZone($start_timestamp, {timezone})) >= toDate({start_date})');
  expect(sent.query.query).toContain('toDate(toTimeZone(timestamp, {timezone})) <= toDate({end_date})');
  expect(sent.query.query).not.toMatch(/OFFSET/i);

  const second = await call('analytics_acquisition_report', { ...query, goal_ids: ["event:sign'up", 'action:11'], limit: 2, cursor: '2' }) as Record<string, unknown>;
  expect(second.next_cursor).toBeUndefined();
  expect(second.rows).toEqual([
    { dimensions: { source: null, medium: null, campaign: null }, metrics: { sessions: 30, conversions: 1, revenue: null }, goal_counts: { "event:sign'up": 1, 'action:11': 0 } },
    { dimensions: { source: null, medium: null, campaign: null }, metrics: { sessions: null, conversions: 2, revenue: null }, goal_counts: { "event:sign'up": 0, 'action:11': 2 } },
  ]);
});

it('groups by entry page when landing_page is set', async () => {
  const cols = ['source', 'medium', 'campaign', 'landing_page', 'attributed', 'sessions', 'conversions', 'revenue', 'revenue_mismatch'];
  const { call, body } = await fixture(settings(), [['google', 'cpc', 'winter', '/pricing', 1, 4, 0, 0, 0], ['google', 'cpc', 'winter', '/', 1, 6, 0, 0, 0]], cols);
  const report = await call('analytics_acquisition_report', { ...query, landing_page: true }) as { rows: Array<{ dimensions: Record<string, unknown>; metrics: Record<string, unknown> }>; notes: string[] };
  expect(report.rows.map(r => [r.dimensions.landing_page, r.metrics.sessions, r.metrics.conversions])).toEqual([['/', 6, null], ['/pricing', 4, null]]);
  expect(report.notes).toEqual(expect.arrayContaining([expect.stringMatching(/no saved conversion goals/)]));
  expect(body().query.query).toContain('$entry_pathname');
  // With no goals and no revenue events, PostHog is asked only for sessions.
  expect(body().query.query).not.toContain('FROM events');
});

it('uses saved conversion goals without goal_ids and reports revenue only in the base currency', async () => {
  const project = settings({
    marketing_analytics_config: { conversion_goals: [{ kind: 'ActionsNode', id: 11, conversion_goal_id: 'g1', conversion_goal_name: 'Purchase', math: 'total' }] },
    revenue_analytics_config: { base_currency: 'USD', filter_test_accounts: false, events: [
      { eventName: 'purchase', revenueProperty: 'amount', revenueCurrencyProperty: { property: 'currency' }, currencyAwareDecimal: true },
    ] },
  });
  const cols = ['source', 'medium', 'campaign', 'attributed', 'sessions', 'conversions', 'goal_0', 'revenue', 'revenue_mismatch'];
  const { call, body } = await fixture(project, [
    ['google', 'cpc', 'winter', 1, 40, 3, 3, 120.5, 0],
    ['bing', 'cpc', 'winter', 1, 8, 1, 1, 10, 1],
    [null, null, null, 0, 0, 1, 1, 99.99, 0],
  ], cols);
  const report = await call('analytics_acquisition_report', query) as { rows: Array<Record<string, unknown>>; currency: string; revenue_basis: string; notes: string[] };
  expect(report.currency).toBe('USD');
  expect(report.revenue_basis).toContain('purchase');
  expect(report.rows).toEqual([
    { dimensions: { source: 'bing', medium: 'cpc', campaign: 'winter' }, metrics: { sessions: 8, conversions: 1, revenue: null } },
    { dimensions: { source: 'google', medium: 'cpc', campaign: 'winter' }, metrics: { sessions: 40, conversions: 3, revenue: 120.5 } },
    { dimensions: { source: null, medium: null, campaign: null }, metrics: { sessions: null, conversions: 1, revenue: 99.99 } },
  ]);
  expect(report.notes).toEqual(expect.arrayContaining([expect.stringMatching(/currency other than USD/)]));
  const sent = body().query;
  expect(sent.values).toMatchObject({ goal_0: 11, revenue_event_0: 'purchase', revenue_amount_0: 'amount', revenue_currency_0: 'currency', base_currency: 'USD' });
  // Minor units for USD are divided by 100.
  expect(sent.query).toContain('/ 100, event = {revenue_event_0}');
});

it.each([
  [{ base_currency: 'USD', events: [{ eventName: 'purchase', revenueProperty: 'amount', revenueCurrencyProperty: { static: 'EUR' } }] }, /does not convert/],
  [{ base_currency: 'USD', events: [{ eventName: 'purchase', revenueProperty: 'amount' }] }, /lacks/],
  [{ base_currency: 'USD', events: [] }, /No revenue events/],
])('leaves revenue unavailable when the configured source is not reliable (%#)', async (revenue_analytics_config, note) => {
  const { call, body } = await fixture(settings({ revenue_analytics_config }), [['google', 'cpc', 'winter', 1, 4, 0, 0, 0, 0, 0]]);
  const report = await call('analytics_acquisition_report', { ...query, goal_ids: ['action:11'] }) as { rows: Array<{ metrics: Record<string, unknown> }>; currency: unknown; notes: string[] };
  expect(report.currency).toBeNull(); expect(report.rows[0]!.metrics.revenue).toBeNull();
  expect(report.notes).toEqual(expect.arrayContaining([expect.stringMatching(note)]));
  expect(body().query.query).not.toContain('revenue_event');
});

it('says how many saved goals it left out, and accepts every listed goal ID', async () => {
  const filtered = { kind: 'EventsNode', event: 'purchase', properties: [{ key: 'value', operator: 'gt', value: 100, type: 'event' }] };
  const report = async (conversion_goals: unknown[], args = {}) => {
    const { call } = await fixture(settings({ marketing_analytics_config: { conversion_goals } }));
    return await call('analytics_acquisition_report', { ...query, ...args }) as { notes: string[] };
  };
  const none = await report([filtered, { kind: 'ActionsNode', id: 99 }]);
  expect(none.notes).toEqual(expect.arrayContaining([expect.stringMatching(/left out 2 of 2 saved conversion goals/)]));
  expect(none.notes.join()).not.toMatch(/no saved conversion goals/);
  const long = 'e'.repeat(400), plain = { kind: 'EventsNode', event: long };
  expect((await report([filtered, plain])).notes).toEqual(expect.arrayContaining([expect.stringMatching(/left out 1 of 2/)]));
  expect((await report([plain])).notes.join()).not.toMatch(/left out/);
  expect((await report([filtered, plain], { goal_ids: ['event:' + long] })).notes.join()).not.toMatch(/left out/);
});

it('validates goals, cursors and the result shape', async () => {
  const { call, send } = await fixture();
  await expect(call('analytics_acquisition_report', { ...query, goal_ids: ['action:12'] })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(call('analytics_acquisition_report', { ...query, goal_ids: ['event:$pageview'] })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(call('analytics_acquisition_report', { ...query, cursor: 'abc' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  expect(send.mock.calls.some(([url]) => url.endsWith('/query/'))).toBe(false);
  const broken = await fixture(settings(), [['google']], ['source']);
  await expect(broken.call('analytics_acquisition_report', query)).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  const many = await fixture(settings(), Array.from({ length: 10_001 }, (_, i) => ['s' + i, null, null, 1, 1, 0, 0, 0, 0, 0]));
  await expect(many.call('analytics_acquisition_report', query)).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
});

it('reports the same inclusive day once in the project timezone', async () => {
  const { call, body } = await fixture(settings({ timezone: 'Pacific/Kiritimati' }), []);
  const report = await call('analytics_acquisition_report', { ...query, end_date: '2026-11-01' }) as { rows: unknown[]; date_range: Record<string, unknown> };
  expect(report.rows).toEqual([]);
  expect(report.date_range).toEqual({ start: '2026-11-01', end: '2026-11-01', timezone: 'Pacific/Kiritimati' });
  const sent = body().query;
  expect(sent.values).toMatchObject({ start_date: '2026-11-01', end_date: '2026-11-01', timezone: 'Pacific/Kiritimati' });
  // A coarse UTC window covers every offset; the exact test is on the local calendar day.
  expect(sent.query).toContain('$start_timestamp >= toDateTime({start_date}) - INTERVAL 1 DAY AND $start_timestamp < toDateTime({end_date}) + INTERVAL 2 DAY');
});
