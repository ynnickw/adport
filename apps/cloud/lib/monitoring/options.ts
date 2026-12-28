import type { AlertWindow, MetricName, ReportFrequency } from '@adport/core';

// Browser-safe labels shared by the dashboard, emails and tool previews.
export const METRIC_LABELS: Record<MetricName, string> = {
  spend: 'Spend', cpa: 'Cost per conversion (CPA)', roas: 'ROAS', conversions: 'Conversions', conversion_value: 'Conversion value',
  clicks: 'Clicks', impressions: 'Impressions', ctr: 'Click-through rate (CTR)', cpc: 'Cost per click (CPC)', cpm: 'Cost per 1,000 impressions (CPM)',
};
export const metricShortName = (metric: MetricName) => METRIC_LABELS[metric].match(/\(([A-Z]+)\)$/)?.[1] ?? METRIC_LABELS[metric];

export const WINDOW_LABELS: Record<AlertWindow, string> = {
  today: 'Today so far', '1_day': '1 complete day', '3_days': '3 complete days', '7_days': '7 complete days',
  '14_days': '14 complete days', '30_days': '30 complete days',
};
export const FREQUENCY_LABELS: Record<ReportFrequency, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' };
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

const MONEY = new Set<MetricName>(['spend', 'cpa', 'conversion_value', 'cpc', 'cpm']);
const RATIOS = new Set<MetricName>(['cpa', 'roas', 'ctr', 'cpc', 'cpm']);
const CONVERSION_METRICS = new Set<MetricName>(['cpa', 'roas', 'conversions', 'conversion_value']);
export const isMoney = (metric: MetricName) => MONEY.has(metric);
export const isRatio = (metric: MetricName) => RATIOS.has(metric);
export const dependsOnConversions = (metric: MetricName) => CONVERSION_METRICS.has(metric);
export const supportsToday = (metric: MetricName, condition: 'above' | 'below') => condition === 'above' && !isRatio(metric);

/** A missing metric is N/A, never zero. A missing currency is never guessed. Pass `digits` to replace the usual rounding. */
export function formatMetric(metric: MetricName, value: number | null | undefined, currency?: string | null, digits?: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A';
  const number = (usual: number) => new Intl.NumberFormat('en', { maximumFractionDigits: digits ?? usual }).format(value);
  if (metric === 'roas') return number(2) + '×';
  if (metric === 'ctr') return number(2) + '%';
  if (!isMoney(metric)) return number(1);
  // A click for less than a cent is not free.
  const cents = value !== 0 && Math.abs(value) < 0.01 ? 4 : undefined;
  return currency ? new Intl.NumberFormat('en', { style: 'currency', currency, maximumFractionDigits: digits ?? cents }).format(value)
    : number(cents ?? 2) + ' (account currency)';
}

/** A threshold, goal or budget exactly as it is saved and compared. */
export const formatTarget = (metric: MetricName, value: number, currency?: string | null) => formatMetric(metric, value, currency, 20);

export function describeCondition(alert: { metric: MetricName; condition: 'above' | 'below'; threshold: number; currency?: string | null }): string {
  return `${METRIC_LABELS[alert.metric]} ${alert.condition} ${formatTarget(alert.metric, alert.threshold, alert.currency)}`;
}

type NamedAlert = Parameters<typeof describeCondition>[0];
/** The automatic name of an alert. A long target is shortened, so the condition always fits into 120 characters. */
export function alertName(target: string, alert: NamedAlert): string {
  const condition = `: ${describeCondition(alert)}`;
  return target.slice(0, 120 - condition.length) + condition;
}
/** The target in an automatic name. Undefined when someone chose the name. */
export function namedTarget(name: string, alert: NamedAlert): string | undefined {
  // The currency can become known only after the alert was named.
  const condition = [alert.currency, null].map(currency => `: ${describeCondition({ ...alert, currency })}`).find(text => name.endsWith(text));
  return condition && name.slice(0, -condition.length);
}
export const reportName = (frequency: ReportFrequency) => `${FREQUENCY_LABELS[frequency]} performance report`;

export function describeSchedule(schedule: { frequency: ReportFrequency; weekday: number | null; hour: number; time_zone: string } & { day_of_month: number | null }): string {
  const day = schedule.frequency === 'weekly' ? ` on ${WEEKDAYS[schedule.weekday! - 1]}`
    : schedule.frequency === 'monthly' ? ` on day ${schedule.day_of_month}` : '';
  return `${FREQUENCY_LABELS[schedule.frequency]}${day} at ${String(schedule.hour).padStart(2, '0')}:00 (${schedule.time_zone})`;
}
