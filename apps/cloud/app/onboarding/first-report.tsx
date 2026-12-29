import { useState } from 'react';
import { Button } from '@/components/ui/controls';
import { formatMoney, formatNumber } from '@/components/ui/ui';
import { ReportCoverage } from '@/components/dashboard/report-coverage';
import { overviewRangeParams } from '@/lib/dashboard/overview-range';
import { useSummary } from '../dashboard/use-summary';

function Figures({ spend, clicks, conversions }: { spend: string; clicks: string; conversions: string }) {
  return <dl>{[['Spend', spend], ['Clicks', clicks], ['Conversions', conversions]].map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function FirstReport({ organizationId }: { organizationId: string }) {
  const [period, setPeriod] = useState<'last_7_days' | 'last_30_days'>('last_7_days');
  const { summary, error, retry } = useSummary(organizationId, overviewRangeParams(period).toString());
  const groups = summary?.summary?.groups ?? [];
  const number = (value?: number | null) => value == null ? 'N/A' : formatNumber(value);
  return <section className="setup-report" aria-label="First ad report" aria-live="polite">
    <span className="setup-period">{period === 'last_7_days' ? 'Last 7 days' : 'Last 30 days'}</span>
    <ReportCoverage warnings={summary?.warnings} limited={summary?.truncated || summary?.summary?.complete === false} />
    {error ? <p>{error} <Button type="button" className="link-button" onClick={retry}>Retry report</Button></p>
      : !summary ? <p>Loading campaign data…</p>
      : !summary.rows.length || !groups.length ? <p>No campaign results returned. {period === 'last_7_days'
        ? <Button type="button" className="link-button" onClick={() => setPeriod('last_30_days')}>Try 30 days</Button>
        : 'Check the enabled accounts or continue setup.'}</p>
      : <>
        {groups.map(({ key, currency, accounts, metrics }) => <div key={key}>
          {groups.length > 1 || !currency ? <strong>{currency ?? 'Unknown currency · ' + accounts[0]?.account_id}</strong> : null}
          <Figures spend={currency && metrics.spend != null ? formatMoney(metrics.spend, currency) : number(metrics.spend)}
            clicks={number(metrics.clicks)} conversions={number(metrics.conversions)} />
        </div>)}
      </>}
  </section>;
}
