import { Provider, formatMoney, formatNumber } from '@/components/ui/ui';
import type { compareAccounts, comparisonWindows } from '@/lib/dashboard/comparison';

const metrics = { spend: 'Spend', conversions: 'Conversions', cpa: 'Cost per conversion', clicks: 'Clicks' };
const keys = Object.keys(metrics) as (keyof typeof metrics)[];
export function Comparison({ groups, windows, impact }: {
  groups: ReturnType<typeof compareAccounts>; windows: ReturnType<typeof comparisonWindows>; impact: boolean;
}) {
  return <>
    {groups.map(({ provider, account, currency, previous, current, flags }) => {
      const money = (n: number) => currency ? formatMoney(n, currency) : formatNumber(n);
      const format = (key: keyof typeof metrics, n: number | null) => n === null ? 'N/A'
        : key === 'spend' || key === 'cpa' ? money(n) : formatNumber(n);
      return <section className="card review-block" key={JSON.stringify([provider,account,currency])}>
        <div className="card-head"><Provider name={provider} /><span className="card-note">{impact && '7 days after vs. before · '}{account} · {currency || 'Currency unavailable'}</span></div>
        <div className="review-grid">{keys.map(key => {
          const a = previous[key], b = current[key];
          const monetary = key === 'spend' || key === 'cpa';
          const change = a !== null && a > 0 && b !== null && (!monetary || currency) ? (b / a - 1) * 100 : null;
          return <div key={key}><span>{metrics[key]}</span><strong>{format(key, b)}</strong>
            {change !== null && <small>{change > 0 ? '+' : ''}{formatNumber(change)}%</small>}
          </div>;
        })}</div>
        {flags.length > 0 && <div className="review-note">
          {flags.slice(0, 3).map((flag,i) => <div key={i}>{flag.name} · {money(flag.spend)} spent · 0 tracked conversions</div>)}
        </div>}
        <details className="review-details">
          <summary>Details</summary>
          <p>{impact ? 'Before' : 'Previous week'} · {windows.before.start} – {windows.before.end}</p>
          <p>{keys.map(key => metrics[key] + ' ' + format(key, previous[key])).join(' · ')}</p>
          <p>{impact ? 'After' : 'Last 7 days'} · {windows.after.start} – {windows.after.end}</p>
          {impact && <p>Other changes may also affect account results.</p>}
          <p>Conversions can arrive late. N/A means unavailable.</p>
        </details>
      </section>;
    })}
  </>;
}
