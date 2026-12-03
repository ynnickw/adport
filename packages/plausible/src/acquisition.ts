import { AdportError, type AcquisitionQuery, type AcquisitionReport, type AcquisitionRow } from '@adport/core';
import type { PlausibleClient, PlausibleQuery, PlausibleQueryResult } from './client.js';
import type { PlausibleGoal } from './provider.js';

const UTM = ['visit:utm_source', 'visit:utm_medium', 'visit:utm_campaign'] as const;
const GOAL_PAGE = 10_000, MAX_GOAL_PAGES = 10;
// Plausible substitutes "(not set)" for an empty UTM value; entry pages are returned raw.
const dimension = (value: unknown): string | null => typeof value === 'string' && value && value !== '(not set)' ? value : null;
const count = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
type Revenue = { value: number; currency: string };
const revenue = (value: unknown): Revenue | null => typeof value === 'object' && value !== null && typeof (value as Revenue).value === 'number'
  && Number.isFinite((value as Revenue).value) && typeof (value as Revenue).currency === 'string' && /^[A-Z]{3}$/.test((value as Revenue).currency) ? value as Revenue : null;

function cursorOffset(q: AcquisitionQuery): number {
  if (!q.cursor) return 0;
  const match = /^([sl])\.(\d{1,7})$/.exec(q.cursor);
  if (!match) throw new AdportError('INVALID_INPUT', 'Invalid Plausible report cursor.');
  if ((match[1] === 'l') !== q.landing_page) throw new AdportError('INVALID_INPUT', 'This cursor belongs to a report with a different landing_page setting.');
  return Number(match[2]);
}

/** Every goal completion per acquisition group. Joined client-side because a goal filter would also restrict visits. */
async function goalRows(client: PlausibleClient, base: Omit<PlausibleQuery, 'metrics'>, withRevenue: boolean): Promise<PlausibleQueryResult> {
  const all: PlausibleQueryResult = { results: [], meta: {} };
  for (let page = 0; page < MAX_GOAL_PAGES; page++) {
    const result = await client.query({ ...base, metrics: withRevenue ? ['events', 'total_revenue'] : ['events'], pagination: { limit: GOAL_PAGE, offset: page * GOAL_PAGE } });
    if (page === 0) all.meta = result.meta;
    all.results.push(...result.results);
    if (result.results.length < GOAL_PAGE) return all;
  }
  throw new AdportError('PROVIDER_ERROR', 'This Plausible goal breakdown exceeds the report limit. Choose a shorter date range.');
}

export async function readAcquisition(client: PlausibleClient, siteId: string, q: AcquisitionQuery, selected: PlausibleGoal[],
  timezone: () => Promise<string | null>): Promise<AcquisitionReport> {
  const offset = cursorOffset(q);
  const dims = q.landing_page ? [...UTM, 'visit:entry_page'] : [...UTM];
  const date_range: [string, string] = [q.start_date, q.end_date];
  const notes = new Set<string>();
  const goalBase = { site_id: siteId, date_range, dimensions: [...dims, 'event:goal'] };
  const goals = async () => {
    try { return { result: await goalRows(client, goalBase, true), revenue: true }; }
    catch (error) {
      // Community Edition has no revenue metrics and rejects them as unknown.
      if (!(error instanceof AdportError && (error.details as { reason?: string } | undefined)?.reason === 'bad_request')) throw error;
      return { result: await goalRows(client, goalBase, false), revenue: false };
    }
  };
  const [sessions, completions, tz] = await Promise.all([
    client.query({ site_id: siteId, metrics: ['visits'], date_range, dimensions: dims,
      order_by: [['visits', 'desc'], ...dims.map(d => [d, 'asc'] as [string, 'asc'])], pagination: { limit: q.limit + 1, offset } }),
    goals(), timezone(),
  ]);

  const key = (values: unknown[]) => JSON.stringify(values.slice(0, dims.length));
  const byGroup = new Map<string, { goals: Map<string, number>; revenue: number }>();
  const currencies = new Set<string>();
  for (const { dimensions, metrics } of completions.result.results) {
    const goal = dimensions[dims.length], events = count(metrics[0]);
    if (typeof goal !== 'string' || events === null) throw new AdportError('PROVIDER_ERROR', 'Plausible returned an invalid goal completion row.');
    const group = byGroup.get(key(dimensions)) ?? { goals: new Map<string, number>(), revenue: 0 };
    group.goals.set(goal, (group.goals.get(goal) ?? 0) + events);
    const amount = completions.revenue ? revenue(metrics[1]) : null;
    if (amount) { currencies.add(amount.currency); group.revenue += amount.value; }
    byGroup.set(key(dimensions), group);
  }

  const warning = completions.result.meta.metric_warnings as Record<string, { code?: unknown }> | undefined;
  const revenueWarning = typeof warning?.total_revenue?.code === 'string' ? warning.total_revenue.code : undefined;
  let currency: string | null = null;
  const revenueAvailable = completions.revenue && !revenueWarning && currencies.size <= 1;
  let revenueBasis = 'Plausible revenue goal amounts (total_revenue) in the goal currency, across all goals.';
  if (!completions.revenue) {
    revenueBasis = 'Unavailable: this Plausible instance does not provide revenue metrics.';
    notes.add('Revenue metrics are unavailable on this Plausible instance, so revenue is null.');
  } else if (revenueWarning) {
    revenueBasis = 'Unavailable: no revenue goals apply to this site.';
    notes.add(revenueWarning === 'revenue_goals_unavailable' ? 'The Plausible plan behind this key does not include revenue goals, so revenue is null.'
      : 'This site has no revenue goals configured, so revenue is null.');
  } else if (currencies.size > 1) {
    revenueBasis = 'Unavailable: revenue goals use several currencies.';
    notes.add('Revenue goals on this site use several currencies, so revenue is null. Compare revenue per goal in Plausible.');
  } else if (currencies.size === 1) currency = [...currencies][0]!;
  else notes.add('No revenue goal completed in this range. Revenue is zero and its currency is unresolved.');

  const rows: AcquisitionRow[] = [];
  for (const { dimensions, metrics } of sessions.results.slice(0, q.limit)) {
    const group = byGroup.get(key(dimensions));
    const goalCount = (name: string) => group?.goals.get(name) ?? 0;
    const allGoals = group ? [...group.goals.values()].reduce((a, b) => a + b, 0) : 0;
    const visits = count(metrics[0]);
    if (visits === null && metrics[0] !== null) throw new AdportError('PROVIDER_ERROR', 'Plausible returned an invalid visit count.');
    rows.push({
      dimensions: { source: dimension(dimensions[0]), medium: dimension(dimensions[1]), campaign: dimension(dimensions[2]),
        ...(q.landing_page ? { landing_page: typeof dimensions[3] === 'string' && dimensions[3] ? dimensions[3] : null } : {}) },
      metrics: { sessions: visits, conversions: selected.length ? selected.reduce((sum, g) => sum + goalCount(g.displayName), 0) : allGoals,
        revenue: revenueAvailable ? Math.round((group?.revenue ?? 0) * 100) / 100 : null },
      ...(selected.length ? { goal_counts: Object.fromEntries(selected.map(g => [g.id, goalCount(g.displayName)])) } : {}),
    });
  }
  const next = sessions.results.length > q.limit ? `${q.landing_page ? 'l' : 's'}.${offset + q.limit}` : undefined;
  return {
    rows, date_range: { start: q.start_date, end: q.end_date, timezone: tz }, currency,
    attribution: 'Plausible visits grouped by the raw utm_source, utm_medium and utm_campaign of the session entry page. Untagged sessions have null dimensions. Conversions count goal completions (Plausible total conversions) in the session’s group; an event that completes several goals counts once per goal.',
    revenue_basis: revenueBasis, notes: [...notes], ...(next ? { next_cursor: next } : {}),
  };
}
