import type { AlertWindow, DateRange, MetricName, ReportFrequency, ReportRow } from '@adport/core';
import { canonicalAccountId } from '../connections/account-scope';
import { isRatio } from './options';

const DAY = 86_400_000, HOUR = 3_600_000;
/** At most one "triggered" email per alert in this period, so a value hovering at its threshold cannot flood an inbox. */
export const ALERT_EMAIL_COOLDOWN_MS = DAY;
/** Platforms publish the last hours of a day late, so a day only counts as complete a few hours after it ends. */
const SETTLE_MS = 3 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const available = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function isTimeZone(value: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(value)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
}

/** The calendar date in a time zone, as UTC midnight milliseconds for date arithmetic. */
function localDay(now: Date, timeZone: string): number {
  return Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now));
}

export function alertRange(window: AlertWindow, delayDays: number, now: Date, timeZone: string): DateRange {
  if (window === 'today') { const today = iso(localDay(now, timeZone)); return { start: today, end: today }; }
  const end = localDay(new Date(now.getTime() - SETTLE_MS), timeZone) - (1 + delayDays) * DAY;
  return { start: iso(end - (Number.parseInt(window, 10) - 1) * DAY), end: iso(end) };
}

/** Request only what a metric needs. Some platforms reject metrics they do not support. */
export function requiredMetrics(metric: MetricName, minimumSpend: number | null): MetricName[] {
  const base: Partial<Record<MetricName, MetricName[]>> = {
    cpa: ['spend', 'conversions', 'cpa'], roas: ['spend', 'conversion_value', 'roas'], ctr: ['clicks', 'impressions', 'ctr'],
    cpc: ['spend', 'clicks', 'cpc'], cpm: ['spend', 'impressions', 'cpm'],
  };
  const metrics = base[metric] ?? [metric];
  return minimumSpend && !metrics.includes('spend') ? ['spend', ...metrics] : metrics;
}

export interface AlertCondition {
  provider: string; accountId: string; campaignId: string | null;
  metric: MetricName; condition: 'above' | 'below'; threshold: number; minimumSpend: number | null;
}
export type Evaluation =
  | { state: 'no_data'; detail: string; value: null }
  | { state: 'ok' | 'breach'; value: number | null; detail?: string };

/**
 * Judge one complete, successful provider read. Failed or truncated reads must
 * never reach this function. Absent rows and metrics are "no data", not zero.
 */
export function evaluateAlert(alert: AlertCondition, rows: readonly ReportRow[]): Evaluation {
  const account = canonicalAccountId(alert.provider, alert.accountId);
  const matching = rows.filter(row => row.provider === alert.provider && canonicalAccountId(row.provider, row.accountId) === account
    && (alert.campaignId === null ? row.entity.level === 'account' : row.entity.level === 'campaign' && row.entity.id === alert.campaignId));
  if (!matching.length) return { state: 'no_data', detail: 'The platform reported no activity for these dates.', value: null };
  const sum = (metric: MetricName) => matching.every(row => available(row.metrics[metric]))
    ? matching.reduce((total, row) => total + row.metrics[metric]!, 0) : null;
  const reported = matching.length === 1 ? matching[0]!.metrics[alert.metric] : undefined;
  const ratio = (top: number | null, bottom: number | null, factor = 1) =>
    top !== null && bottom !== null ? (bottom > 0 ? top / bottom * factor : null) : available(reported) ? reported : null;
  const spend = sum('spend');
  if (alert.minimumSpend && isRatio(alert.metric)) {
    if (spend === null) return { state: 'no_data', detail: 'The platform did not report spend, so the minimum spend could not be checked.', value: null };
    if (spend < alert.minimumSpend) return { state: 'no_data', detail: 'Spend has not reached the minimum for this alert.', value: null };
  }
  let value: number | null;
  switch (alert.metric) {
    case 'cpa': {
      const conversions = sum('conversions');
      // No CPA exists without conversions. Once more than the target was spent for none, the target is missed at any count up to one.
      if (conversions === 0 && spend !== null && alert.condition === 'above' && spend > alert.threshold) {
        return { state: 'breach', value: null, detail: 'More than the CPA threshold was spent without a tracked conversion.' };
      }
      value = ratio(spend, conversions); break;
    }
    case 'roas': value = ratio(sum('conversion_value'), spend); break;
    case 'ctr': value = ratio(sum('clicks'), sum('impressions'), 100); break;
    case 'cpc': value = ratio(spend, sum('clicks')); break;
    case 'cpm': value = ratio(spend, sum('impressions'), 1000); break;
    default: value = sum(alert.metric);
  }
  if (value === null) return { state: 'no_data', detail: 'The platform did not report enough data to calculate this metric.', value: null };
  const breach = alert.condition === 'above' ? value > alert.threshold : value < alert.threshold;
  return { state: breach ? 'breach' : 'ok', value };
}

export interface OpenIncident { rangeStart: string; notifiedAt: Date | null }
export interface LastNotice { notifiedAt: Date; rangeStart: string }
export interface Transition {
  close?: 'recovered' | 'period_ended';
  open?: true;
  email?: 'triggered' | 'recovered';
}

/** Decide what changes after a successful check. Notices happen once per incident. */
export function transition(input: {
  window: AlertWindow; range: DateRange; evaluation: Evaluation; open: OpenIncident | null; lastNotice: LastNotice | null; now: Date;
}): Transition {
  const { window, range, evaluation, lastNotice, now } = input;
  const result: Transition = {};
  let open = input.open;
  // "Today" starts again at midnight. Yesterday's overspend neither recovers nor continues.
  if (open && window === 'today' && open.rangeStart !== range.start) { result.close = 'period_ended'; open = null; }
  if (evaluation.state === 'no_data') return result;
  if (evaluation.state === 'ok') {
    if (open) { result.close = 'recovered'; if (open.notifiedAt) result.email = 'recovered'; }
    return result;
  }
  if (!open) result.open = true;
  const mayNotify = !lastNotice || (window === 'today' ? lastNotice.rangeStart !== range.start
    : now.getTime() - lastNotice.notifiedAt.getTime() >= ALERT_EMAIL_COOLDOWN_MS);
  if (!open?.notifiedAt && mayNotify) result.email = 'triggered';
  return result;
}

const nextHour = (now: Date, hours: number) => new Date(Math.floor(now.getTime() / HOUR) * HOUR + hours * HOUR);
/** Whole hours, so a cron that starts a minute late does not push every check back an hour. */
export function nextCheck(now: Date, everyHours: number, failures = 0): Date {
  return nextHour(now, failures ? Math.min(2 ** (failures - 1), Math.max(6, everyHours)) : everyHours);
}

export interface ScheduleTiming { frequency: ReportFrequency; weekday: number | null; dayOfMonth: number | null; hour: number; timeZone: string }

function zonedTime(day: number, hour: number, timeZone: string): Date {
  const wall = day + hour * HOUR;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const offset = (at: number) => {
    const p = Object.fromEntries(parts.formatToParts(at).map(part => [part.type, part.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - Math.floor(at / 60_000) * 60_000;
  };
  // Twice, because the first guess can sit on the other side of a daylight saving change.
  return new Date(wall - offset(wall - offset(wall)));
}

/** The first occurrence strictly after a moment. Missed occurrences are skipped, not replayed. */
export function nextRun(schedule: ScheduleTiming, after: Date): Date {
  const first = localDay(after, schedule.timeZone);
  for (let index = 0; index <= 62; index++) {
    const day = first + index * DAY, date = new Date(day);
    if (schedule.frequency === 'weekly' && (date.getUTCDay() || 7) !== schedule.weekday) continue;
    if (schedule.frequency === 'monthly' && date.getUTCDate() !== schedule.dayOfMonth) continue;
    const run = zonedTime(day, schedule.hour, schedule.timeZone);
    if (run > after) return run;
  }
  throw new Error('The report schedule has no next occurrence.');
}

/** Complete periods only, taken from the occurrence rather than the time a retry happens to run. */
export function reportPeriod(frequency: ReportFrequency, scheduledFor: Date, timeZone: string): { before: DateRange; after: DateRange } {
  const today = localDay(scheduledFor, timeZone);
  if (frequency === 'monthly') {
    const date = new Date(today), month = (offset: number) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1);
    return { before: { start: iso(month(-2)), end: iso(month(-1) - DAY) }, after: { start: iso(month(-1)), end: iso(month(0) - DAY) } };
  }
  const days = frequency === 'weekly' ? 7 : 1;
  return {
    before: { start: iso(today - 2 * days * DAY), end: iso(today - (days + 1) * DAY) },
    after: { start: iso(today - days * DAY), end: iso(today - DAY) },
  };
}
