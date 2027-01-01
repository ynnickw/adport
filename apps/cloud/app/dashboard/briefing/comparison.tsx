import { Provider, formatMoney, formatNumber } from '@/components/ui/ui';
import { percentChange, type compareAccounts, type comparisonWindows } from '@/lib/dashboard/comparison';

export const metrics = { spend: 'Spend', conversions: 'Conversions', cpa: 'Cost per conversion', clicks: 'Clicks' };
const keys = Object.keys(metrics) as (keyof typeof metrics)[];
export function Comparison({ groups, windows, campaign }: {
  campaign: { id: string; name: string } | null;
  groups: ReturnType<typeof compareAccounts>; windows: ReturnType<typeof comparisonWindows>;
}) {
  return <>
    {groups.map(({ provider, account, currency, previous, current, flags }) => {
      const money = (n: number) => currency ? formatMoney(n, currency) : formatNumber(n);
      const format = (key: keyof typeof metrics, n: number | null) => n === null ? 'N/A'
        : key === 'spend' || key === 'cpa' ? money(n) : formatNumber(n);
      return <section className="card review-block" key={JSON.stringify([provider,account,currency])}>
        <div className="card-head"><Provider name={provider} /><span className="card-note">7 days after vs. before · {account} · {currency || 'Currency unavailable'}</span></div>
        <p className="review-note">{campaign
          ? <>Campaign · <strong>{campaign.name || 'Unnamed'}</strong> · ID {campaign.id}</>
          : <>Whole account · Could not isolate one campaign across both weeks.</>}</p>
        <div className="review-grid">{keys.map(key => {
          const a = previous[key], b = current[key];
          const monetary = key === 'spend' || key === 'cpa';
          const change = monetary && !currency ? null : percentChange(b, a);
          return <div key={key}><span>{metrics[key]}</span><strong>{format(key, b)}</strong>
            {change && <small>{change}</small>}
          </div>;
        })}</div>
        {flags.length > 0 && <div className="review-note">
          {flags.slice(0, 3).map((flag,i) => <div key={i}>{flag.name} · {money(flag.spend)} spent · 0 tracked conversions</div>)}
        </div>}
        <details className="review-details">
          <summary>Dates and previous results (UTC)</summary>
          <p>Before · {windows.before.start} – {windows.before.end}</p>
          <p>{keys.map(key => metrics[key] + ' ' + format(key, previous[key])).join(' · ')}</p>
          <p>After · {windows.after.start} – {windows.after.end}</p>
          <p>Other edits and seasonal changes can affect these results.</p>
          <p>Conversions can arrive late. N/A means unavailable.</p>
        </details>
      </section>;
    })}
  </>;
}
