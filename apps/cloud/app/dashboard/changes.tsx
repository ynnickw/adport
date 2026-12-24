import type { ReportRow } from '@adport/core';
import { campaignChanges, percentChange } from '@/lib/dashboard/comparison';
import { formatMoney, formatNumber } from '@/components/ui/ui';
import { ProviderLogo, providerLabel } from '@/components/connections/logos';
import { DashboardLink } from '@/components/dashboard/dashboard-navigation';

export function Changes({ before, after, currency }: { before: ReportRow[]; after: ReportRow[]; currency: string }) {
  const changes = campaignChanges(before, after);
  if (!changes.length) return null;
  const count = (value: number | null) => value === null ? 'N/A' : formatNumber(value);
  return <section className="card movers">
    <div className="card-head"><h2>What changed</h2>
      <DashboardLink className="card-note" href="/dashboard/alerts?report=new#scheduled-reports">Weekly email</DashboardLink>
    </div>
    {changes.map(({ key, provider, name, previous, current, metric }) => {
      const format = (value: number | null) => value === null ? 'N/A' : metric === 'conversions' ? count(value) : formatMoney(value, currency);
      const label = metric === 'cpa' ? 'Cost per conversion' : metric === 'spend' ? 'Spend' : 'Conversions';
      return <div key={key} className="mover">
        <span className="provider-logo" aria-label={providerLabel(provider)} role="img"><ProviderLogo name={provider} /></span>
        <div><strong>{name}</strong><p>{label} {format(previous[metric])} → {format(current[metric])}</p>
          <small>{metric === 'conversions' ? 'Spend ' + formatMoney(current.spend!, currency)
            : 'Conversions ' + count(previous.conversions) + ' → ' + count(current.conversions)}</small></div>
        <b>{percentChange(current[metric], previous[metric])}</b>
      </div>;
    })}
    <div className="table-footnote">Recent conversions may still arrive.</div>
  </section>;
}
