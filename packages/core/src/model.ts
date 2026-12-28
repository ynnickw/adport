export const METRICS = [
  'spend',
  'impressions',
  'clicks',
  'conversions',
  'conversion_value',
  'ctr',
  'cpc',
  'cpm',
  'cpa',
  'roas',
] as const;
export type MetricName = (typeof METRICS)[number];
type BaseMetric = Exclude<MetricName, 'ctr' | 'cpc' | 'cpm' | 'cpa' | 'roas'>;
type MetricValues = Partial<Record<MetricName, number>>;

/** Numerator, denominator and factor of each ratio metric. */
const RATIOS: Partial<Record<MetricName, readonly [BaseMetric, BaseMetric, number]>> = {
  ctr: ['clicks', 'impressions', 100],
  cpc: ['spend', 'clicks', 1],
  cpm: ['spend', 'impressions', 1000],
  cpa: ['spend', 'conversions', 1],
  roas: ['conversion_value', 'spend', 1],
};

/** Base metrics a provider must request to report the given metrics. */
export function metricInputs(requested: MetricName[]): BaseMetric[] {
  return requested.flatMap((metric) => {
    const ratio = RATIOS[metric];
    return ratio ? [ratio[0], ratio[1]] : [metric as BaseMetric];
  });
}

/** Adds each ratio whose inputs are known. A zero denominator gives `whenZero`; without it the ratio stays absent. */
export function addRatios(metrics: MetricValues, whenZero?: number): MetricValues {
  for (const [metric, [numerator, denominator, factor]] of Object.entries(RATIOS)) {
    const top = metrics[numerator], bottom = metrics[denominator];
    if (top === undefined || bottom === undefined) continue;
    const value = bottom ? (top / bottom) * factor : whenZero;
    if (value !== undefined) metrics[metric as MetricName] = value;
  }
  return metrics;
}

/** Rounds known metrics to two decimals and drops unknown ones. */
export function roundMetrics(metrics: MetricValues): MetricValues {
  return Object.fromEntries(
    Object.entries(metrics).filter(([, value]) => value !== undefined).map(([metric, value]) => [metric, Math.round(value * 100) / 100]),
  );
}

export const ENTITY_LEVELS = ['account', 'campaign', 'ad_group', 'ad'] as const;
export type EntityLevel = (typeof ENTITY_LEVELS)[number];

export const DATE_PRESETS = ['today', 'yesterday', 'last_7_days', 'last_30_days', 'this_month'] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];

/** ISO dates, inclusive on both ends. */
export interface DateRange {
  start: string;
  end: string;
}

export interface NormalizedQuery {
  /** Provider ids to query; omit for all connected providers. */
  providers?: string[];
  /** Account ids to include; omit for all accounts of the selected providers. */
  accountIds?: string[];
  level: EntityLevel;
  metrics: MetricName[];
  dateRange: DateRange | DatePreset;
  limit?: number;
}

export interface ReportRow {
  provider: string;
  accountId: string;
  /** Present only for reads scoped to one exact provider reporting date. */
  date?: string;
  /** Account currency; absent when the provider cannot supply it. Never infer FX. */
  currency?: string;
  entity: { level: EntityLevel; id: string; name: string; status?: string; campaignId?: string };
  metrics: Partial<Record<MetricName, number>>;
}

export interface Report {
  rows: ReportRow[];
  truncated?: boolean;
}

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function resolveDateRange(range: DateRange | DatePreset, now = new Date()): DateRange {
  if (typeof range !== 'string') return range;
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const daysAgo = (n: number) => new Date(today.getTime() - n * 86_400_000);
  switch (range) {
    case 'today':
      return { start: iso(today), end: iso(today) };
    case 'yesterday':
      return { start: iso(daysAgo(1)), end: iso(daysAgo(1)) };
    case 'last_7_days':
      return { start: iso(daysAgo(7)), end: iso(daysAgo(1)) };
    case 'last_30_days':
      return { start: iso(daysAgo(30)), end: iso(daysAgo(1)) };
    case 'this_month':
      return { start: iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))), end: iso(today) };
  }
}

export function rangeDayCount(range: DateRange): number {
  const start = Date.parse(`${range.start}T00:00:00Z`);
  const end = Date.parse(`${range.end}T00:00:00Z`);
  return Math.max(1, Math.round((end - start) / 86_400_000) + 1);
}
