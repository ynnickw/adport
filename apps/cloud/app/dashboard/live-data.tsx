'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { PiWallet, PiCursorClick, PiTarget, PiChartBar, PiArrowRight } from 'react-icons/pi';
import { precedingRange, percentChange } from '@/lib/dashboard/comparison';
import { Changes } from './changes';
import type { DateRange, ReportRow } from '@adport/core';
import { DashboardPageHeader, Empty, Metric, formatMoney, formatNumber } from '@/components/ui/ui';
import { CampaignTable } from '@/components/dashboard/campaign-table';
import { LoadingStatus, Notice, SkeletonRows } from '@/components/ui/feedback';
import { Button } from '@/components/ui/controls';
import { Select } from '@/components/ui/select';
import type { DashboardReportSummary } from '@/lib/dashboard/report-summary';
import { DateRangePicker } from '@/components/ui/date-range-picker';
import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { ReportCoverage } from '@/components/dashboard/report-coverage';
import { overviewRangeLabel, overviewRangeParams, shortRangeLabel, type OverviewRange } from '@/lib/dashboard/overview-range';

interface Summary {
  resolved_range?: DateRange;
  rows: ReportRow[];
  summary?: DashboardReportSummary;
  truncated?: boolean;
  warnings?: Array<{ provider: string; message: string }>;
}

function partial(data: Summary) {
  return Boolean(data.warnings?.length || data.truncated || data.summary?.complete === false);
}

/** The Overview with its report. The period and currency of the whole page stand in its header, above `children`. */
export function LiveData({ organizationId, connected, initialRange = 'last_7_days', children }: { organizationId: string; connected: boolean; initialRange?: OverviewRange; children?: ReactNode }) {
  const [range, setRange] = useState<OverviewRange>(initialRange);
  const rangeQuery = overviewRangeParams(range).toString();
  const [result, setResult] = useState<{ query: string; data: Summary }>();
  const [failure, setFailure] = useState<{ query: string; message: string }>();
  const [attempt, setAttempt] = useState(0);
  const summary = result?.query === rangeQuery ? result.data : undefined;
  const error = failure?.query === rangeQuery ? failure.message : undefined;
  const [groupKey, setGroupKey] = useState('');
  useEffect(() => {
    setFailure(undefined);
    if (!connected) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      setFailure({ query: rangeQuery, message: 'Campaign data took too long to load. Retry the report or choose a shorter date range.' });
    }, 25_000);
    void fetch(`/api/dashboard/summary?organization_id=${organizationId}&${rangeQuery}`, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const body = await response.json() as Summary & { error?: string };
        if (!response.ok) throw new Error(body.error ?? 'Unable to load campaign data.');
        if (!controller.signal.aborted) setResult({ query: rangeQuery, data: body });
      }).catch((reason: unknown) => {
        if (!controller.signal.aborted) setFailure({ query: rangeQuery, message: reason instanceof Error ? reason.message : 'Unable to load campaign data.' });
      }).finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [connected, organizationId, rangeQuery, attempt]);

  function changeRange(next: OverviewRange) {
    setRange(next);
    const url = new URL(window.location.href);
    for (const key of ['range', 'from', 'to']) url.searchParams.delete(key);
    overviewRangeParams(next).forEach((value, key) => url.searchParams.set(key, value));
    window.history.replaceState(null, '', url);
  }

  const [comparison, setComparison] = useState<{ source: Summary; prior?: Summary; range: DateRange }>();
  useEffect(() => {
    if (!summary?.resolved_range || partial(summary) || !summary.summary?.groups.length) return;
    const range = precedingRange(summary.resolved_range);
    const controller = new AbortController();
    const unavailable = () => setComparison({ source: summary, range });
    const timer = setTimeout(() => { controller.abort(); unavailable(); }, 25_000);
    void fetch('/api/dashboard/summary?organization_id=' + organizationId + '&' + overviewRangeParams(range),
      { cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const prior: Summary = await response.json();
      if (!controller.signal.aborted) setComparison({ source: summary, range, prior: partial(prior) ? undefined : prior });
    }).catch(() => { if (!controller.signal.aborted) unavailable(); }).finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [summary, organizationId]);

  const groups = summary?.summary?.groups ?? [];
  const group = groups.find(item => item.key === groupKey) ?? groups[0];
  const rows = (summary?.rows ?? []).filter(row => !group || (group.currency ? row.currency === group.currency : group.accounts.some(account => account.provider === row.provider && account.account_id === row.accountId)));
  const totals = group?.metrics;
  const loading = connected && !summary && !error;
  const compared = comparison?.source === summary ? comparison : undefined;
  const prior = compared?.prior?.summary?.groups.find(item => item.key === group?.key && item.currency === group?.currency);
  const change = (key: 'spend' | 'clicks' | 'conversions' | 'roas') =>
    prior && group?.currency ? percentChange(totals?.[key], prior.metrics[key]) ?? undefined : undefined;
  const number = (value: number | null | undefined) => loading ? '…' : value == null ? 'N/A' : formatNumber(value);
  const spend = totals?.spend == null ? 'N/A' : group?.currency ? formatMoney(totals.spend, group.currency) : formatNumber(totals.spend);

  return <>
    <DashboardPageHeader title="Overview" note={prior && compared && group?.currency ? `vs. ${shortRangeLabel(compared.range)}` : compared ? 'Previous period unavailable' : undefined}
      action={<div className="performance-toolbar" role="group" aria-label="Report filters">
          <DateRangePicker value={range} onChange={changeRange} />
          {groups.length > 1 ? <Select aria-label="Performance currency or account" value={group?.key} onValueChange={setGroupKey} options={groups.map(item => ({ value: item.key, label: item.currency ?? `Unlabelled · ${item.accounts[0]?.account_id ?? 'account'}` }))} /> : group?.currency ? <span className="overview-currency" aria-label="Reporting currency">{group.currency}</span> : group ? <span className="status warn">Currency unavailable</span> : null}
        </div>} />
    {children}
    {error ? <Notice tone="error">{error}</Notice> : null}
    <section className="overview-performance" aria-label="Performance">
      <ReportCoverage warnings={summary?.warnings} limited={Boolean(summary?.truncated || (summary?.summary?.complete === false && !summary.warnings?.length))} />
      <section className="metrics overview-metrics" aria-label="Performance summary" aria-busy={loading}>
        <Metric label="Spend" delta={change('spend')} icon={<PiWallet />} value={loading ? '…' : spend} caption={group?.currency ? `In ${group.currency}` : group ? 'Currency unavailable' : 'Account currency'} foot="Spend in the selected currency. Unlabelled currencies stay separate by account; no exchange-rate conversion is applied." />
        <Metric label="Clicks" delta={change('clicks')} icon={<PiCursorClick />} value={number(totals?.clicks)} caption={totals?.impressions == null ? 'Reported clicks' : `${formatNumber(totals.impressions)} impressions`} foot={`${number(totals?.impressions)} impressions in this group. Figures cover ${overviewRangeLabel(range).toLowerCase()}.`} />
        <Metric label="Conversions" delta={change('conversions')} icon={<PiTarget />} value={number(totals?.conversions)} caption="Platform-reported" foot="Reported by each advertising platform. Conversion definitions and attribution can differ; this is not a deduplicated customer count." />
        <Metric label="ROAS" delta={change('roas')} icon={<PiChartBar />} value={totals?.roas == null ? loading ? '…' : 'N/A' : `${formatNumber(totals.roas)}×`} caption="Return on ad spend" foot="Conversion value divided by spend in this currency group. Uses spend-weighted reported ROAS when conversion value is unavailable. A dash means the ratio cannot be calculated." />
      </section>
    </section>
    {prior && compared?.prior && group?.currency && <Changes currency={group.currency} after={rows}
      before={compared.prior.rows.filter(row => row.currency === group.currency)} />}
    <section className="card overview-campaigns">
      <div className="card-head"><div className="overview-section-title"><h2>Campaign activity</h2><p>{overviewRangeLabel(range)}{group?.currency ? ` · ${group.currency}` : ''}</p></div><div className="report-links overview-report-links"><Link href="/dashboard/findings">Findings</Link><Link className="button secondary small" href={'/dashboard/reports?' + rangeQuery}>Campaign report <PiArrowRight aria-hidden="true" /></Link></div></div>
      {loading ? <div className="card-body"><LoadingStatus className="sr-only">Loading campaign activity…</LoadingStatus><SkeletonRows /></div>
        : error ? <div className="empty"><h3>Campaign activity unavailable</h3><Button type="button" className="button secondary small" onClick={() => { setFailure(undefined); setAttempt(current => current + 1); }}>Retry report</Button></div>
        : rows.length === 0 ? <Empty title={summary && partial(summary) ? 'No rows from available sources' : 'No campaign activity in this range'} copy={summary && partial(summary) ? 'Some data could not be read. Check your connections.' : 'Try a different date range or check that your ad accounts are enabled.'} />
        : <><CampaignTable rows={rows.slice(0, 12)} responsive />{rows.length > 12 ? <div className="table-footnote">{`Showing 12 of ${rows.length} loaded campaigns${group?.currency ? ` in ${group.currency}` : ''}`}</div> : null}</>}
    </section>
  </>;
}
