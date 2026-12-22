import type { AlertWindow, DateRange, MetricName, ReportRow } from '@adport/core';
import { canonicalAccountId } from '../connections/account-scope';
import { isRatio } from './options';
import { DAY, HOUR } from './timing';
export { alertRange, isTimeZone, nextRun, reportPeriod, type ScheduleTiming } from './timing';

/** At most one "triggered" email per alert in this period, so a value hovering at its threshold cannot flood an inbox. */
export const ALERT_EMAIL_COOLDOWN_MS = DAY;
const available = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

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
