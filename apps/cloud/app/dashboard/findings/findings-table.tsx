'use client';

import { FindingActions } from './finding-actions';
import { useState } from 'react';
import type { AuditFinding } from '@adport/core';
import { Button, Disclosure } from '@/components/ui/controls';
import { FilterButtons } from '@/components/ui/list-controls';
import { DataCell, DataTable } from '@/components/ui/data-table';
import { Empty, Provider } from '@/components/ui/ui';

const Severity = {
  critical: { label: 'Critical', tone: 'critical', rank: 0 },
  warn: { label: 'Warning', tone: 'warn', rank: 1 },
  info: { label: 'Info', tone: 'neutral', rank: 2 },
} as const;
const statusLabels = { open: 'Open', dismissed: 'Dismissed', applied: 'Applied' } as const;

type FindingRow = Pick<AuditFinding, 'id' | 'title' | 'detail' | 'recommendation' | 'severity' | 'provider' | 'accountId' | 'entity' | 'status' | 'updatedAt'> & { actionable?: boolean; updatedLabel: string; updatedTitle?: string };

export function FindingsTable({ findings, projectId }: { findings: FindingRow[]; projectId?: string }) {
  const [view, setView] = useState<'open' | 'resolved' | 'all'>('open');
  const open = findings.filter(finding => finding.status === 'open').length;
  const visible = findings.filter(finding => view === 'all' || (finding.status === 'open') === (view === 'open'))
    .sort((a, b) => (view === 'open' ? Severity[a.severity].rank - Severity[b.severity].rank : 0) || b.updatedAt.localeCompare(a.updatedAt));
  return <>
    <FilterButtons className="connection-filters" label="Filter findings" value={view} onChange={setView}
      options={([['open', 'Open', open], ['resolved', 'Resolved', findings.length - open], ['all', 'All', findings.length]] as const)
        .map(([value, label, count]) => ({ value, label, count }))} />
    {visible.length ? <DataTable responsive className="compact-rows findings-table" columns={['Severity', 'Finding', 'Platform', 'Status', 'Updated']}>
      {visible.map(finding => <tr key={finding.id}>
        <DataCell label="Severity"><span className={`status ${Severity[finding.severity].tone}`}>{Severity[finding.severity].label}</span></DataCell>
        <DataCell label="Finding" className="row-body"><strong className="row-text">{finding.title}</strong><div className="cell-sub">{finding.entity.name || finding.entity.id}<span className="row-account"> · {finding.accountId}</span></div>
          <Disclosure className="history-details finding-details" label="Details">
            {finding.detail ? <p>{finding.detail}</p> : null}<p><strong>Recommendation</strong><br />{finding.recommendation}</p>
          </Disclosure>
          {projectId && finding.status === 'open' && <FindingActions key={finding.updatedAt} projectId={projectId} finding={finding} />}
        </DataCell>
        <DataCell label="Platform" className="row-logo"><Provider name={finding.provider} /><div className="cell-sub">{finding.accountId}</div></DataCell>
        <DataCell label="Status" className={finding.status === 'open' ? 'row-open' : undefined}><span className={`status ${finding.status === 'open' ? 'warn' : 'neutral'}`}>{statusLabels[finding.status]}</span></DataCell>
        <DataCell label="Updated" className="row-time"><time dateTime={finding.updatedAt} title={finding.updatedTitle}>{finding.updatedLabel}</time></DataCell>
      </tr>)}
    </DataTable> : <Empty heading="h3" title={view === 'open' ? 'No open findings' : 'No resolved findings'}
      copy={view === 'open' ? 'Nothing needs attention from the latest audits.' : 'Applied and dismissed findings will appear here.'}>
      <Button className="button secondary small" type="button" onClick={() => setView('all')}>View all findings</Button>
    </Empty>}
  </>;
}
