import { describe, expect, it, vi } from 'vitest';
import { createContext } from '@adport/core';
import { PlausibleClient, PlausibleProvider, type PlausibleQuery } from '../src/index.js';

// Request and response shapes verified 2026-12 against https://plausible.io/docs/stats-api:
// POST /api/v2/query with site_id, metrics, ISO date pair date_range, dimensions, order_by and
// pagination { limit, offset }; results[] carry dimensions[] and metrics[] in query order. Empty UTM
// values come back as "(not set)". Revenue metrics are { value, currency, short, long } objects,
// or null with meta.metric_warnings when no revenue goal applies. Goal listings follow
// https://plausible.io/docs/sites-api. All values are synthetic.
type Row = { dimensions: string[]; metrics: unknown[] };
const eur = (value: number) => ({ value, currency: 'EUR', short: `€${value}`, long: `€${value.toFixed(2)}` });
interface Site { goals: unknown[]; sessions: Row[]; completions: Row[]; meta?: Record<string, unknown>; timezone?: string; revenueError?: boolean }
const sites: Record<string, Site> = {
  'example.com': {
    timezone: 'Europe/Berlin',
    goals: [{ id: 11, goal_type: 'event', display_name: 'Signup', event_name: 'Signup', page_path: null, custom_props: {} },
      { id: 12, goal_type: 'page', display_name: 'Visit /thanks', event_name: null, page_path: '/thanks', custom_props: {} },
      { id: 13, goal_type: 'event', display_name: 'Purchase', event_name: 'Purchase', page_path: null, custom_props: {} }],
    sessions: [
      { dimensions: ['google', 'cpc', 'winter'], metrics: [40] },
      { dimensions: ['(not set)', '(not set)', '(not set)'], metrics: [30] },
      { dimensions: ['newsletter', 'email', 'autumn'], metrics: [25] },
      { dimensions: ['facebook', '(not set)', 'spring'], metrics: [5] },
    ],
    completions: [
      { dimensions: ['google', 'cpc', 'winter', 'Signup'], metrics: [6, null] },
      { dimensions: ['google', 'cpc', 'winter', 'Visit /thanks'], metrics: [4, null] },
      { dimensions: ['google', 'cpc', 'winter', 'Purchase'], metrics: [2, eur(120.5)] },
      { dimensions: ['(not set)', '(not set)', '(not set)', 'Signup'], metrics: [3, null] },
      { dimensions: ['facebook', '(not set)', 'spring', 'Purchase'], metrics: [1, eur(19.99)] },
    ],
  },
  // A second site whose goal ID 11 names a different goal.
  'other.example': {
    goals: [{ id: 11, goal_type: 'event', display_name: 'Demo request', event_name: 'Demo request', page_path: null, custom_props: {} }],
    sessions: [{ dimensions: ['google', 'cpc', 'winter'], metrics: [9] }],
    completions: [{ dimensions: ['google', 'cpc', 'winter', 'Demo request'], metrics: [2, null] }],
    meta: { metric_warnings: { total_revenue: { code: 'no_revenue_goals_matching', warning: 'Revenue metrics are null as there are no matching revenue goals.' } } },
  },
};

function fixture(overrides: Partial<Site> = {}) {
  const queries: PlausibleQuery[] = [];
  const send = vi.fn(async (url: string, init: { method: string; body?: string }) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/api/v1/sites/goals') return Response.json({ goals: sites[searchParams.get('site_id')!]!.goals, meta: { after: null, before: null, limit: 100 } });
    if (pathname.startsWith('/api/v1/sites/')) {
      const domain = decodeURIComponent(pathname.slice('/api/v1/sites/'.length));
      return Response.json({ domain, timezone: sites[domain]!.timezone ?? 'UTC', custom_properties: [] });
    }
    if (pathname !== '/api/v2/query' || init.method !== 'POST') throw new Error('Unexpected request ' + pathname);
    const q = JSON.parse(init.body!) as PlausibleQuery;
    queries.push(q);
    const site = { ...sites[q.site_id]!, ...(q.site_id === 'example.com' ? overrides : {}) };
    const { limit, offset } = q.pagination!;
    if (q.metrics[0] === 'visits') {
      const landing = q.dimensions!.length === 4;
      const rows = landing ? site.sessions.flatMap(r => [{ dimensions: [...r.dimensions, '/'], metrics: [Number(r.metrics[0]) - 2] }, { dimensions: [...r.dimensions, '/pricing'], metrics: [2] }]) : site.sessions;
      return Response.json({ results: rows.slice(offset, offset + limit), meta: {}, query: q });
    }
    if (q.metrics.includes('total_revenue') && site.revenueError) return Response.json({ error: "Unknown metric '\"total_revenue\"'." }, { status: 400 });
    const landing = q.dimensions!.length === 5;
    const rows = site.completions.map(r => ({ dimensions: landing ? [...r.dimensions.slice(0, 3), '/', r.dimensions[3]!] : r.dimensions, metrics: r.metrics.slice(0, q.metrics.length) }));
    return Response.json({ results: rows.slice(offset, offset + limit), meta: site.meta ?? {}, query: q });
  });
  const provider = new PlausibleProvider(new PlausibleClient({ apiKey: 'test-key' }, send as never));
  return { send, queries, provider, call: async (name: string, args: object) => {
    const rt = await createContext({ providerModules: [{ provider, tools: [] }] });
    return rt.registry.call(name, args, rt.ctx);
  } };
}
const query = { provider: 'plausible', account_id: 'example.com', start_date: '2026-11-01', end_date: '2026-11-07' };

describe('Plausible acquisition report', () => {
  it('sends the documented v2 queries and joins full-group visits with goal completions', async () => {
    const { call, queries } = fixture();
    const report = await call('analytics_acquisition_report', query) as Record<string, any>;
    expect(queries).toEqual([
      { site_id: 'example.com', metrics: ['visits'], date_range: ['2026-11-01', '2026-11-07'], dimensions: ['visit:utm_source', 'visit:utm_medium', 'visit:utm_campaign'],
        order_by: [['visits', 'desc'], ['visit:utm_source', 'asc'], ['visit:utm_medium', 'asc'], ['visit:utm_campaign', 'asc']], pagination: { limit: 51, offset: 0 } },
      { site_id: 'example.com', date_range: ['2026-11-01', '2026-11-07'], dimensions: ['visit:utm_source', 'visit:utm_medium', 'visit:utm_campaign', 'event:goal'],
        metrics: ['events', 'total_revenue'], pagination: { limit: 10000, offset: 0 } },
    ]);
    expect(report).toMatchObject({ provider: 'plausible', account_id: 'example.com', currency: 'EUR', notes: [],
      date_range: { start: '2026-11-01', end: '2026-11-07', timezone: 'Europe/Berlin' } });
    expect(report.next_cursor).toBeUndefined();
    expect(report.rows).toEqual([
      { dimensions: { source: 'google', medium: 'cpc', campaign: 'winter' }, metrics: { sessions: 40, conversions: 12, revenue: 120.5 } },
      { dimensions: { source: null, medium: null, campaign: null }, metrics: { sessions: 30, conversions: 3, revenue: 0 } },
      { dimensions: { source: 'newsletter', medium: 'email', campaign: 'autumn' }, metrics: { sessions: 25, conversions: 0, revenue: 0 } },
      { dimensions: { source: 'facebook', medium: null, campaign: 'spring' }, metrics: { sessions: 5, conversions: 1, revenue: 19.99 } },
    ]);
  });

  it('counts only the selected pageview and custom-event goals while visits and revenue cover the group', async () => {
    const { call } = fixture();
    const report = await call('analytics_acquisition_report', { ...query, goal_ids: ['12', '11'] }) as Record<string, any>;
    expect(report.rows.map((r: any) => [r.metrics, r.goal_counts])).toEqual([
      [{ sessions: 40, conversions: 10, revenue: 120.5 }, { 12: 4, 11: 6 }],
      [{ sessions: 30, conversions: 3, revenue: 0 }, { 12: 0, 11: 3 }],
      [{ sessions: 25, conversions: 0, revenue: 0 }, { 12: 0, 11: 0 }],
      [{ sessions: 5, conversions: 0, revenue: 19.99 }, { 12: 0, 11: 0 }],
    ]);
    await expect(call('analytics_acquisition_report', { ...query, goal_ids: ['99'] })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('isolates sites whose goal IDs overlap', async () => {
    const { call, send } = fixture();
    const report = await call('analytics_acquisition_report', { ...query, account_id: 'other.example', goal_ids: ['11'] }) as Record<string, any>;
    expect(report.rows).toEqual([{ dimensions: { source: 'google', medium: 'cpc', campaign: 'winter' }, metrics: { sessions: 9, conversions: 2, revenue: null }, goal_counts: { 11: 2 } }]);
    expect(report).toMatchObject({ currency: null, notes: ['This site has no revenue goals configured, so revenue is null.'] });
    for (const [url, init] of send.mock.calls) expect(String(url) + (init.body ?? '')).not.toContain('example.com');
  });

  it('pages with a stable order and binds the cursor to the landing-page setting', async () => {
    const { call, queries } = fixture();
    const first = await call('analytics_acquisition_report', { ...query, limit: 2 }) as Record<string, any>;
    expect(first.rows.map((r: any) => r.metrics.sessions)).toEqual([40, 30]);
    expect(first.next_cursor).toBe('s.2');
    const second = await call('analytics_acquisition_report', { ...query, limit: 2, cursor: first.next_cursor }) as Record<string, any>;
    expect(queries.at(-2)!.pagination).toEqual({ limit: 3, offset: 2 });
    expect(second.rows.map((r: any) => r.metrics.sessions)).toEqual([25, 5]);
    expect(second.next_cursor).toBeUndefined();
    await expect(call('analytics_acquisition_report', { ...query, landing_page: true, cursor: 's.2' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(call('analytics_acquisition_report', { ...query, cursor: '0.1' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('breaks visits and completions down by entry page', async () => {
    const { call, queries } = fixture();
    const report = await call('analytics_acquisition_report', { ...query, landing_page: true, goal_ids: ['11'], limit: 3 }) as Record<string, any>;
    expect(queries[0]!.dimensions).toEqual(['visit:utm_source', 'visit:utm_medium', 'visit:utm_campaign', 'visit:entry_page']);
    expect(queries[0]!.order_by!.at(-1)).toEqual(['visit:entry_page', 'asc']);
    expect(queries[1]!.dimensions).toEqual(['visit:utm_source', 'visit:utm_medium', 'visit:utm_campaign', 'visit:entry_page', 'event:goal']);
    expect(report.rows).toEqual([
      { dimensions: { source: 'google', medium: 'cpc', campaign: 'winter', landing_page: '/' }, metrics: { sessions: 38, conversions: 6, revenue: 120.5 }, goal_counts: { 11: 6 } },
      { dimensions: { source: 'google', medium: 'cpc', campaign: 'winter', landing_page: '/pricing' }, metrics: { sessions: 2, conversions: 0, revenue: 0 }, goal_counts: { 11: 0 } },
      { dimensions: { source: null, medium: null, campaign: null, landing_page: '/' }, metrics: { sessions: 28, conversions: 3, revenue: 0 }, goal_counts: { 11: 3 } },
    ]);
    expect(report.next_cursor).toBe('l.3');
  });

  it('returns empty rows for a range without data', async () => {
    const { call } = fixture({ sessions: [], completions: [] });
    expect(await call('analytics_acquisition_report', query)).toMatchObject({ rows: [], currency: null,
      notes: ['No revenue goal completed in this range. Revenue is zero and its currency is unresolved.'] });
  });

  it('nulls revenue when revenue goals use several currencies', async () => {
    const { call } = fixture({ completions: [
      { dimensions: ['google', 'cpc', 'winter', 'Purchase'], metrics: [2, eur(10)] },
      { dimensions: ['google', 'cpc', 'winter', 'Signup'], metrics: [1, { value: 5, currency: 'USD', short: '$5', long: '$5.00' }] },
    ] });
    const report = await call('analytics_acquisition_report', query) as Record<string, any>;
    expect(report.currency).toBeNull();
    expect(report.rows[0].metrics).toEqual({ sessions: 40, conversions: 3, revenue: null });
    expect(report.revenue_basis).toMatch(/several currencies/);
  });

  it('retries without revenue on an instance that does not know the metric', async () => {
    const { call, queries } = fixture({ revenueError: true });
    const report = await call('analytics_acquisition_report', query) as Record<string, any>;
    expect(queries.filter(q => q.metrics[0] === 'events').map(q => q.metrics)).toEqual([['events', 'total_revenue'], ['events']]);
    expect(report.rows[0].metrics).toEqual({ sessions: 40, conversions: 12, revenue: null });
    expect(report.notes).toEqual(['Revenue metrics are unavailable on this Plausible instance, so revenue is null.']);
  });

  it('pages through a large goal breakdown', async () => {
    const many = Array.from({ length: 10_001 }, (_, i) => ({ dimensions: ['google', 'cpc', 'c' + i, 'Signup'], metrics: [1, null] }));
    const { call, queries } = fixture({ completions: many });
    await call('analytics_acquisition_report', query);
    expect(queries.filter(q => q.metrics[0] === 'events').map(q => q.pagination)).toEqual([{ limit: 10000, offset: 0 }, { limit: 10000, offset: 10000 }]);
  });
});
