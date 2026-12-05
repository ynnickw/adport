import type { ReportRow } from '@adport/core';
import { DataCell, DataTable } from '../ui/data-table';
import { Chevron } from '../ui/controls';
import { Provider, formatMoney, formatNumber, sentenceCase } from '../ui/ui';

const metrics = [
  { key: 'spend', label: 'Spend', short: 'Spend' },
  { key: 'impressions', label: 'Impressions', short: 'Impr.' },
  { key: 'clicks', label: 'Clicks', short: 'Clicks' },
  { key: 'conversions', label: 'Conversions', short: 'Conv.' },
  { key: 'roas', label: 'ROAS', short: 'ROAS' },
] as const;

export function CampaignTable({ rows, includeImpressions = false, responsive = false, accountPrefix = '' }: {
  rows: ReportRow[]; includeImpressions?: boolean; responsive?: boolean; accountPrefix?: string;
}) {
  const displayed = includeImpressions ? metrics : metrics.filter(metric => metric.key !== 'impressions');
  return <DataTable responsive={responsive} className="campaign-report-table" columns={[
    'Campaign', 'Platform', 'Status',
    ...displayed.map(({ key, short, label }) => ({ id: key, label: short === label ? short : <abbr title={label}>{short}</abbr>, align: 'end' as const })),
  ]}>
    {rows.map(row => <tr key={`${row.provider}:${row.accountId}:${row.entity.id}`}>
      <DataCell label="Campaign" className="campaign-name"><CampaignName name={row.entity.name || row.entity.id} /><div className="cell-sub">{accountPrefix}{row.accountId}</div></DataCell>
      <DataCell label="Platform" className="campaign-platform"><Provider name={row.provider} /></DataCell>
      <DataCell label="Status" className="campaign-status">{row.entity.status ? <span className={`status ${/paused|disabled|removed/i.test(row.entity.status) ? 'neutral' : ''}`}>{sentenceCase(row.entity.status)}</span> : 'N/A'}</DataCell>
      {displayed.map(({ key, label }) => {
        const value = row.metrics[key];
        return <DataCell key={key} label={label} numeric>{value == null ? 'N/A'
          : key === 'spend' ? row.currency ? formatMoney(value, row.currency) : <span>{formatNumber(value)}<span className="cell-sub">Currency unavailable</span></span>
          : key === 'roas' ? `${formatNumber(value)}×` : formatNumber(value)}</DataCell>;
      })}
    </tr>)}
  </DataTable>;
}

function CampaignName({ name }: { name: string }) {
  if (Array.from(name).length <= 72) return <strong>{name}</strong>;
  return <details className="campaign-name-details">
    <summary><strong>{name}</strong><Chevron direction="right" /></summary>
  </details>;
}
