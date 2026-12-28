import { describe, expect, it } from 'vitest';
import type { MetricName, ReportRow } from '@adport/core';
import { alertRange, evaluateAlert, isTimeZone, nextCheck, nextRun, reportPeriod, requiredMetrics, transition, type AlertCondition, type Evaluation, type ScheduleTiming } from '@/lib/monitoring/rules';
import { describeCondition, formatMetric, supportsToday } from '@/lib/monitoring/options';

const row = (metrics: Partial<Record<MetricName, number>>, entity: Partial<ReportRow['entity']> = {}): ReportRow =>
  ({ provider: 'google', accountId: '123-456-7890', entity: { level: 'account', id: '1234567890', name: 'Account', ...entity }, metrics });
const alert = (values: Partial<AlertCondition> = {}): AlertCondition =>
  ({ provider: 'google', accountId: '1234567890', campaignId: null, metric: 'spend', condition: 'above', threshold: 100, minimumSpend: null, ...values });

describe('evaluation windows', () => {
  it('uses the calendar of the alert time zone and only days that ended hours ago', () => {
    const at = (iso: string, zone: string, delay = 0) => alertRange('3_days', delay, new Date(iso), zone);
    expect(at('2026-03-10T12:00:00Z', 'UTC')).toEqual({ start: '2026-03-07', end: '2026-03-09' });
    expect(at('2026-03-10T01:00:00Z', 'UTC')).toEqual({ start: '2026-03-06', end: '2026-03-08' });
    expect(at('2026-03-10T12:00:00Z', 'Pacific/Auckland')).toEqual({ start: '2026-03-07', end: '2026-03-09' });
    expect(at('2026-03-10T16:00:00Z', 'Pacific/Auckland')).toEqual({ start: '2026-03-08', end: '2026-03-10' });
    expect(at('2026-03-10T12:00:00Z', 'UTC', 2)).toEqual({ start: '2026-03-05', end: '2026-03-07' });
  });
  it('reads the current local day without a settling delay', () => {
    expect(alertRange('today', 0, new Date('2026-03-10T23:30:00Z'), 'Europe/Berlin')).toEqual({ start: '2026-03-11', end: '2026-03-11' });
  });
  it('only accepts real IANA names', () => {
    expect(['Europe/Berlin', 'UTC', 'America/Argentina/Buenos_Aires'].every(isTimeZone)).toBe(true);
    expect(['Berlin', '+02:00', '', 'Europe/Nowhere'].some(isTimeZone)).toBe(false);
  });
  it('only lets growing totals trigger on an incomplete day', () => {
    expect(supportsToday('spend', 'above')).toBe(true);
    expect(supportsToday('spend', 'below')).toBe(false);
    expect(supportsToday('cpa', 'above')).toBe(false);
  });
});

describe('alert evaluation', () => {
  it('compares strictly and matches the account across ID formats', () => {
    expect(evaluateAlert(alert(), [row({ spend: 100 })])).toMatchObject({ state: 'ok', value: 100 });
    expect(evaluateAlert(alert(), [row({ spend: 100.01 })])).toMatchObject({ state: 'breach' });
    expect(evaluateAlert(alert({ condition: 'below' }), [row({ spend: 0 })])).toMatchObject({ state: 'breach', value: 0 });
  });
  it('never treats a missing row or metric as zero', () => {
    expect(evaluateAlert(alert({ condition: 'below' }), [])).toMatchObject({ state: 'no_data', value: null });
    expect(evaluateAlert(alert({ condition: 'below' }), [row({ clicks: 4 })])).toMatchObject({ state: 'no_data', value: null });
    expect(evaluateAlert(alert({ metric: 'conversions', condition: 'below', threshold: 5 }), [row({ conversions: 1 }), row({})])).toMatchObject({ state: 'no_data' });
  });
  it('ignores rows of another account, platform or campaign', () => {
    const other = { ...row({ spend: 999 }), accountId: '999' };
    expect(evaluateAlert(alert(), [other, { ...row({ spend: 999 }), provider: 'meta' }])).toMatchObject({ state: 'no_data' });
    const campaigns = [row({ spend: 999 }, { level: 'campaign', id: 'a' }), row({ spend: 5 }, { level: 'campaign', id: 'b' })];
    expect(evaluateAlert(alert({ campaignId: 'b' }), campaigns)).toMatchObject({ state: 'ok', value: 5 });
  });
  it('calculates ratios from totals instead of averaging rows', () => {
    const rows = [row({ spend: 90, conversions: 9 }), row({ spend: 10, conversions: 0 })];
    expect(evaluateAlert(alert({ metric: 'cpa', threshold: 20 }), rows).value).toBe(100 / 9);
    expect(evaluateAlert(alert({ metric: 'roas', condition: 'below', threshold: 2 }), [row({ spend: 100, conversion_value: 150 })])).toMatchObject({ state: 'breach', value: 1.5 });
    expect(evaluateAlert(alert({ metric: 'roas', condition: 'below', threshold: 2 }), [row({ spend: 100, roas: 3 })])).toMatchObject({ state: 'ok', value: 3 });
    expect(evaluateAlert(alert({ metric: 'ctr', condition: 'below', threshold: 1 }), [row({ clicks: 5, impressions: 1000 })])).toMatchObject({ state: 'breach', value: 0.5 });
  });
  it('trips a CPA alert when the threshold was spent without a conversion, but shows no CPA', () => {
    const cpa = alert({ metric: 'cpa', threshold: 50 });
    expect(evaluateAlert(cpa, [row({ spend: 51, conversions: 0 })])).toMatchObject({ state: 'breach', value: null });
    expect(evaluateAlert(cpa, [row({ spend: 49, conversions: 0 })])).toMatchObject({ state: 'no_data' });
    expect(evaluateAlert({ ...cpa, condition: 'below' }, [row({ spend: 51, conversions: 0 })])).toMatchObject({ state: 'no_data' });
    expect(evaluateAlert(cpa, [row({ spend: 51 })])).toMatchObject({ state: 'no_data' });
  });
  it('waits for the minimum spend before judging a ratio', () => {
    const roas = alert({ metric: 'roas', condition: 'below', threshold: 2, minimumSpend: 50 });
    expect(evaluateAlert(roas, [row({ spend: 10, conversion_value: 0 })])).toMatchObject({ state: 'no_data' });
    expect(evaluateAlert(roas, [row({ spend: 60, conversion_value: 0 })])).toMatchObject({ state: 'breach', value: 0 });
    expect(requiredMetrics('ctr', 50)).toContain('spend');
    expect(requiredMetrics('spend', null)).toEqual(['spend']);
  });
  it('writes N/A for missing values and never guesses a currency', () => {
    expect(formatMetric('cpa', null, 'EUR')).toBe('N/A');
    expect(formatMetric('spend', 12.5, 'EUR')).toBe('€12.50');
    expect(formatMetric('spend', 12.5)).toBe('12.5 (account currency)');
  });
  it('rounds measured values but shows a threshold exactly as saved', () => {
    const condition = (metric: MetricName, threshold: number, currency?: string) => describeCondition({ metric, condition: 'above', threshold, currency });
    expect(condition('cpc', 0.125, 'EUR')).toBe('Cost per click (CPC) above €0.125');
    expect(condition('cpc', 0.004)).toBe('Cost per click (CPC) above 0.004 (account currency)');
    expect(condition('conversions', 0.04)).toBe('Conversions above 0.04');
    expect(condition('roas', 1.125)).toBe('ROAS above 1.125×');
    expect(condition('spend', 100, 'EUR')).toBe('Spend above €100.00');
    expect([0.125, 0.0042, 0].map(value => formatMetric('cpc', value, 'EUR'))).toEqual(['€0.13', '€0.0042', '€0.00']);
  });
});

describe('incident transitions', () => {
  const now = new Date('2026-03-10T12:00:00Z'), range = { start: '2026-03-03', end: '2026-03-09' };
  const breach: Evaluation = { state: 'breach', value: 1 }, ok: Evaluation = { state: 'ok', value: 1 }, noData: Evaluation = { state: 'no_data', value: null, detail: '' };
  const base = { window: '7_days' as const, range, open: null, lastNotice: null, now };
  const open = { rangeStart: '2026-03-02', notifiedAt: new Date('2026-03-08T12:00:00Z') };

  it('emails once per incident and once on recovery', () => {
    expect(transition({ ...base, evaluation: breach })).toEqual({ open: true, email: 'triggered' });
    expect(transition({ ...base, evaluation: breach, open })).toEqual({});
    expect(transition({ ...base, evaluation: ok, open })).toEqual({ close: 'recovered', email: 'recovered' });
    expect(transition({ ...base, evaluation: ok })).toEqual({});
  });
  it('keeps the incident open without data', () => {
    expect(transition({ ...base, evaluation: noData, open })).toEqual({});
    expect(transition({ ...base, evaluation: noData })).toEqual({});
  });
  it('holds a second notice inside 24 hours and sends it when the problem persists', () => {
    const lastNotice = { notifiedAt: new Date('2026-03-10T02:00:00Z'), rangeStart: range.start };
    expect(transition({ ...base, evaluation: breach, lastNotice })).toEqual({ open: true });
    const silent = { rangeStart: range.start, notifiedAt: null };
    expect(transition({ ...base, evaluation: ok, open: silent, lastNotice })).toEqual({ close: 'recovered' });
    expect(transition({ ...base, evaluation: breach, open: silent, lastNotice, now: new Date('2026-03-11T02:00:00Z') })).toEqual({ email: 'triggered' });
  });
  it('starts "today" again at midnight without a false recovery', () => {
    const today = { ...base, window: 'today' as const, range: { start: '2026-03-10', end: '2026-03-10' } };
    const yesterday = { rangeStart: '2026-03-09', notifiedAt: new Date('2026-03-09T20:00:00Z') };
    const lastNotice = { notifiedAt: yesterday.notifiedAt, rangeStart: '2026-03-09' };
    expect(transition({ ...today, evaluation: ok, open: yesterday, lastNotice })).toEqual({ close: 'period_ended' });
    expect(transition({ ...today, evaluation: breach, open: yesterday, lastNotice })).toEqual({ close: 'period_ended', open: true, email: 'triggered' });
    expect(transition({ ...today, evaluation: breach, lastNotice: { ...lastNotice, rangeStart: '2026-03-10' } })).toEqual({ open: true });
  });
});

describe('schedules', () => {
  const timing = (values: Partial<ScheduleTiming>): ScheduleTiming => ({ frequency: 'daily', weekday: null, dayOfMonth: null, hour: 8, timeZone: 'Europe/Berlin', ...values });
  const next = (values: Partial<ScheduleTiming>, after: string) => nextRun(timing(values), new Date(after)).toISOString();
  it('keeps the local hour across daylight saving changes', () => {
    expect(next({}, '2026-03-28T07:00:00Z')).toBe('2026-03-29T06:00:00.000Z');
    expect(next({}, '2026-10-24T06:00:00Z')).toBe('2026-10-25T07:00:00.000Z');
    expect(next({ hour: 2 }, '2026-03-28T12:00:00Z')).toBe('2026-03-29T01:00:00.000Z');
  });
  it.each([
    ['America/Santiago', '2026-09-05T12:00:00Z', '2026-09-06T04:00:00.000Z', '2026-09-05'],
    ['America/Havana', '2027-03-13T12:00:00Z', '2027-03-14T05:00:00.000Z', '2027-03-13'],
    ['Atlantic/Azores', '2027-03-27T12:00:00Z', '2027-03-28T01:00:00.000Z', '2027-03-27'],
  ])('covers each day once when the clocks skip midnight in %s', (timeZone, after, run, day) => {
    expect(next({ timeZone, hour: 0 }, after)).toBe(run);
    expect(reportPeriod('daily', new Date(run), timeZone).after).toEqual({ start: day, end: day });
  });
  it('stays on the same day when the clocks skip its last hour', () => {
    expect(next({ timeZone: 'America/Nuuk', hour: 23 }, '2027-03-27T12:00:00Z')).toBe('2027-03-28T00:00:00.000Z');
  });
  it('finds the next weekday and day of month in the local calendar', () => {
    expect(next({ frequency: 'weekly', weekday: 1 }, '2026-03-10T12:00:00Z')).toBe('2026-03-16T07:00:00.000Z');
    expect(next({ frequency: 'monthly', dayOfMonth: 28 }, '2026-02-28T07:00:00Z')).toBe('2026-03-28T07:00:00.000Z');
    expect(next({ timeZone: 'Pacific/Auckland', hour: 0 }, '2026-06-10T11:59:00Z')).toBe('2026-06-10T12:00:00.000Z');
  });
  it('reports complete periods from the planned occurrence', () => {
    const at = new Date('2026-03-01T07:00:00Z');
    expect(reportPeriod('daily', at, 'Europe/Berlin')).toEqual({ before: { start: '2026-02-27', end: '2026-02-27' }, after: { start: '2026-02-28', end: '2026-02-28' } });
    expect(reportPeriod('weekly', at, 'Europe/Berlin')).toEqual({ before: { start: '2026-02-15', end: '2026-02-21' }, after: { start: '2026-02-22', end: '2026-02-28' } });
    expect(reportPeriod('monthly', new Date('2026-01-01T07:00:00Z'), 'Europe/Berlin')).toEqual({ before: { start: '2025-11-01', end: '2025-11-30' }, after: { start: '2025-12-01', end: '2025-12-31' } });
  });
  it('backs off after failures without waiting longer than the normal cadence needs', () => {
    const now = new Date('2026-03-10T12:05:00Z'), hours = (every: number, failures = 0) => (nextCheck(now, every, failures).getTime() - Date.parse('2026-03-10T12:00:00Z')) / 3_600_000;
    expect([hours(1), hours(6), hours(24)]).toEqual([1, 6, 24]);
    expect([1, 2, 3, 4, 9].map(failures => hours(1, failures))).toEqual([1, 2, 4, 6, 6]);
  });
});
