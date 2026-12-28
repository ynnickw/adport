import { AdportError, type AcquisitionQuery, type AcquisitionReport, type AcquisitionRow, type AnalyticsGoal } from '@adport/core';
import type { HogQLValue, PostHogClient } from './client.js';

export type PostHogGoal = { id: string; kind: 'action'; actionId: number } | { id: string; kind: 'event'; event: string };
export interface RevenueEvent { event: string; amountProperty: string; currencyProperty?: string; divisor: number }
export interface PostHogProject {
  id: string; name: string; timezone?: string; currency?: string;
  revenue: { events: RevenueEvent[]; limitation?: string };
  configuredGoals: Array<AnalyticsGoal & PostHogGoal>;
  /** Number of goals saved in PostHog, including those that Adport cannot count. */
  savedGoals: number;
}

const MAX_GROUPS = 10_000;
const DIMENSIONS = ['source', 'medium', 'campaign'] as const;
const SESSION_FIELDS = { source: '$entry_utm_source', medium: '$entry_utm_medium', campaign: '$entry_utm_campaign', landing_page: '$entry_pathname' } as const;

/**
 * Builds one HogQL query. Every user-supplied value (dates, event names, Action
 * IDs, property names, currency) is a `{placeholder}` resolved by PostHog from
 * `values`; the query text contains only fixed identifiers and integers.
 */
function acquisitionQuery(site: PostHogProject, q: Pick<AcquisitionQuery, 'start_date' | 'end_date' | 'landing_page'>, goals: PostHogGoal[]) {
  const values: Record<string, HogQLValue> = { start_date: q.start_date, end_date: q.end_date };
  const dims: Array<keyof typeof SESSION_FIELDS> = [...DIMENSIONS, ...(q.landing_page ? ['landing_page' as const] : [])];
  const local = (column: string) => site.timezone ? `toDate(toTimeZone(${column}, {timezone}))` : `toDate(${column})`;
  if (site.timezone) values.timezone = site.timezone;
  // Coarse bounds keep the scan on the timestamp index; the exact day test uses the project timezone.
  const range = (column: string) => `${column} >= toDateTime({start_date}) - INTERVAL 1 DAY AND ${column} < toDateTime({end_date}) + INTERVAL 2 DAY`
    + ` AND ${local(column)} >= toDate({start_date}) AND ${local(column)} <= toDate({end_date})`;
  const goalConditions = goals.map((goal, i) => {
    values['goal_' + i] = goal.kind === 'action' ? goal.actionId : goal.event;
    return goal.kind === 'action' ? `matchesAction({goal_${i}})` : `event = {goal_${i}}`;
  });
  const revenue = site.revenue.events.map((r, i) => {
    Object.assign(values, { ['revenue_event_' + i]: r.event, ['revenue_amount_' + i]: r.amountProperty });
    let match = `event = {revenue_event_${i}}`, mismatch = '0';
    if (r.currencyProperty) {
      values['revenue_currency_' + i] = r.currencyProperty;
      values.base_currency = site.currency!;
      const currency = `upper(coalesce(toString(properties[{revenue_currency_${i}}]), ''))`;
      mismatch = `countIf(${match} AND ${currency} != {base_currency})`;
      match += ` AND ${currency} = {base_currency}`;
    }
    return { match: `event = {revenue_event_${i}}`, sum: `sumIf(coalesce(toFloat(properties[{revenue_amount_${i}}]), 0) / ${r.divisor}, ${match})`, mismatch };
  });
  const anyGoal = goalConditions.length ? goalConditions.map(c => `(${c})`).join(' OR ') : '0';
  const goalColumns = (fill?: string) => goalConditions.map((c, i) => `${fill ?? `countIf(${c})`} AS goal_${i}`);
  const sessionDims = dims.map(d => `nullIf(${SESSION_FIELDS[d]}, '') AS ${d}`);
  const eventDims = dims.map(d => `nullIf(session.${SESSION_FIELDS[d]}, '') AS ${d}`);
  const measures = ['sessions', 'conversions', ...goalConditions.map((_, i) => 'goal_' + i), 'revenue', 'revenue_mismatch'];
  const sessions = `SELECT ${[...sessionDims, '1 AS attributed', 'count() AS sessions', '0 AS conversions', ...goalColumns('0'),
    '0 AS revenue', '0 AS revenue_mismatch'].join(', ')} FROM sessions WHERE ${range('$start_timestamp')} GROUP BY ${dims.join(', ')}`;
  const parts = [sessions];
  if (goalConditions.length || revenue.length) {
    const filter = [...goalConditions, ...revenue.map(r => r.match)].map(c => `(${c})`).join(' OR ');
    parts.push(`SELECT ${[...eventDims, `if(empty(toString(coalesce(session.session_id, ''))), 0, 1) AS attributed`, '0 AS sessions',
      `countIf(${anyGoal}) AS conversions`, ...goalColumns(),
      `${revenue.length ? revenue.map(r => r.sum).join(' + ') : '0'} AS revenue`,
      `${revenue.length ? revenue.map(r => r.mismatch).join(' + ') : '0'} AS revenue_mismatch`].join(', ')}`
      + ` FROM events WHERE ${range('timestamp')} AND (${filter}) GROUP BY ${[...dims, 'attributed'].join(', ')}`);
  }
  const query = `SELECT ${[...dims, 'attributed', ...measures.map(m => `sum(${m}) AS ${m}`)].join(', ')}`
    + ` FROM (${parts.join(' UNION ALL ')}) GROUP BY ${[...dims, 'attributed'].join(', ')} LIMIT ${MAX_GROUPS + 1}`;
  return { query, values };
}

const numeric = (v: unknown): number | null => (typeof v === 'number' || typeof v === 'string' && v.trim()) && Number.isFinite(Number(v)) ? Number(v) : null;
const label = (v: unknown): string | null => typeof v === 'string' && v ? v : null;
const order = (a: AcquisitionRow, b: AcquisitionRow) => {
  const x = JSON.stringify(a.dimensions), y = JSON.stringify(b.dimensions);
  return x < y ? -1 : x > y ? 1 : 0;
};

export async function readAcquisition(client: PostHogClient, site: PostHogProject, q: AcquisitionQuery, goals: PostHogGoal[], selected: boolean): Promise<AcquisitionReport> {
  const cursor = q.cursor ?? '0';
  if (!/^\d{1,6}$/.test(cursor)) throw new AdportError('INVALID_INPUT', 'Invalid PostHog report cursor.');
  const offset = Number(cursor);
  const notes: string[] = [];
  const leftOut = selected ? 0 : site.savedGoals - site.configuredGoals.filter(saved => goals.some(goal => goal.id === saved.id)).length;
  if (leftOut) notes.push(`Adport left out ${leftOut} of ${site.savedGoals} saved conversion goals. It cannot count goals with property filters, other counting than total, a data warehouse source or a deleted Action. Select Actions or custom events with goal_ids from analytics_goals to count other conversions.`);
  else if (!goals.length) notes.push('This project has no saved conversion goals. Select Actions or custom events with goal_ids from analytics_goals to count conversions.');
  if (site.revenue.limitation) notes.push(site.revenue.limitation);
  const { query, values } = acquisitionQuery(site, q, goals);
  const result = await client.query(site.id, query, values, 'adport acquisition report');
  if (result.results.length > MAX_GROUPS) throw new AdportError('PROVIDER_ERROR', 'This PostHog report exceeds the group limit. Choose a shorter date range or omit landing_page.');
  const column = new Map(result.columns.map((name, i) => [name, i]));
  for (const name of ['attributed', 'sessions', 'conversions', 'revenue', 'revenue_mismatch', ...DIMENSIONS])
    if (!column.has(name)) throw new AdportError('PROVIDER_ERROR', 'Unexpected PostHog query columns.');
  const attributed: AcquisitionRow[] = [];
  let unattributed: AcquisitionRow | undefined;
  let mismatched = false;
  for (const raw of result.results) {
    const get = (name: string) => raw[column.get(name)!];
    const isAttributed = numeric(get('attributed')) === 1;
    const counts = goals.map((_, i) => numeric(get('goal_' + i)));
    const mismatch = numeric(get('revenue_mismatch'));
    if (mismatch !== 0) mismatched = true;
    const revenue = site.revenue.events.length && mismatch === 0 ? numeric(get('revenue')) : null;
    const row: AcquisitionRow = {
      dimensions: { source: isAttributed ? label(get('source')) : null, medium: isAttributed ? label(get('medium')) : null,
        campaign: isAttributed ? label(get('campaign')) : null, ...(q.landing_page ? { landing_page: isAttributed ? label(get('landing_page')) : null } : {}) },
      metrics: { sessions: isAttributed ? numeric(get('sessions')) : null, conversions: goals.length ? numeric(get('conversions')) : null, revenue },
      ...(selected ? { goal_counts: Object.fromEntries(goals.map((goal, i) => [goal.id, counts[i] ?? null])) } : {}),
    };
    if (isAttributed) attributed.push(row);
    else if (row.metrics.conversions || row.metrics.revenue || revenue === null && site.revenue.events.length) unattributed = row;
  }
  if (mismatched) notes.push(`Some revenue events record a currency other than ${site.currency}. Revenue for those rows is unavailable because Adport does not convert currencies.`);
  if (unattributed) notes.push('The row with null dimensions and null sessions holds conversions without a linked session, such as server-side events.');
  const rows = [...attributed.sort(order), ...(unattributed ? [unattributed] : [])];
  const page = rows.slice(offset, offset + q.limit);
  const next = offset + page.length < rows.length ? String(offset + page.length) : undefined;
  const revenueEvents = site.revenue.events.map(r => r.event).join(', ');
  return {
    rows: page, date_range: { start: q.start_date, end: q.end_date, timezone: site.timezone ?? null },
    currency: site.revenue.events.length ? site.currency ?? null : null,
    attribution: 'PostHog session entry UTM parameters. Each conversion event is credited to the source, medium and campaign of the session it occurred in. Null dimensions are untagged sessions.',
    revenue_basis: site.revenue.events.length
      ? `Sum of the configured PostHog revenue analytics events (${revenueEvents}) in ${site.currency}, across all goals, dated in the range.`
      : 'Unavailable: no reliable PostHog revenue source is configured.',
    notes, ...(next ? { next_cursor: next } : {}),
  };
}
