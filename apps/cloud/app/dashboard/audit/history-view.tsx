import { PiArrowLeft, PiArrowRight } from 'react-icons/pi';
import Link from 'next/link';
import { Empty, DashboardPageHeader, Provider, formatDate, formatRelative, sentenceCase } from '@/components/ui/ui';
import { APPLY_LIMIT_MINUTES, AUDIT_FILTERS, type listAuditEventPage, type AuditFilter } from '@/lib/runtime/audit-history';
import { Disclosure } from '@/components/ui/controls';
import { FilterLinks } from '@/components/ui/list-controls';
import { DataCell, DataTable } from '@/components/ui/data-table';
import { InfoTooltip } from '@/components/ui/info-tooltip';
import { isAdPlatform } from '@/lib/connections/providers';
import { readableRecord } from '@/lib/dashboard/readable-summary';

// Same colours as the adport.dev audit strip: previews orange, applied green, rejections red.
const TONE: Record<string, string> = { validated: 'pending', rejected: 'critical', revoked: 'warn', deletion_requested: 'critical', note: 'neutral', member_removed: 'warn', api_key_revoked: 'warn' };
const EVENT_LABEL: Record<string, string> = { validated: 'Previewed', applied: 'Applied', rejected: 'Rejected', connected: 'Connected', revoked: 'Revoked', note: 'Note' };
// Adport writes the entries about people and access itself. They can hold unquoted names and addresses.
const plain = (provider: string, summary: string) => provider === 'cloud' ? summary : readableRecord(summary);
type HistoryRow = Awaited<ReturnType<typeof listAuditEventPage>>['rows'][number];

function EventStatus({ entry, cutOff }: { entry: Pick<HistoryRow, 'event' | 'phase' | 'outcome'> & { tool?: string }; cutOff: boolean }) {
  if (entry.event === 'member_role_updated' && entry.tool === 'organization_invitation_accept') {
    return <span className="status">Invitation accepted</span>;
  }
  if (entry.event === 'note') {
    if (entry.phase === 'apply_failed' && entry.outcome === 'NOT_STARTED') return <span className="status warn">Not started</span>;
    if (cutOff || (entry.phase === 'apply_failed' && entry.outcome === 'UNCONFIRMED')) return <span className="status critical">Unconfirmed</span>;
    if (entry.phase === 'apply_started') return <span className="status neutral">Approval used</span>;
  }
  return <span className={`status ${TONE[entry.event] ?? ''}`}>{EVENT_LABEL[entry.event] ?? sentenceCase(entry.event)}</span>;
}

function historyHref(filter: AuditFilter, direction?: 'older' | 'newer', cursor?: string) {
  const query = new URLSearchParams();
  if (filter !== 'all') query.set('show', filter);
  if (direction && cursor) query.set(direction, cursor);
  const suffix = query.toString();
  return suffix ? '/dashboard/audit?' + suffix : '/dashboard/audit';
}

export function AuditHistory({ filter, result, paged, currentUserId }: {
  filter: (typeof AUDIT_FILTERS)[number];
  result: Awaited<ReturnType<typeof listAuditEventPage>>;
  paged: boolean;
  currentUserId?: string;
}) {
  const { rows, newerCursor, olderCursor } = result;
  const now = Date.now();
  // Only for the last entry of a change: it started, and no result followed.
  const cutOff = (phase: string | null | undefined, time: Date | string) =>
    phase === 'apply_started' && now - new Date(time).getTime() > APPLY_LIMIT_MINUTES * 60_000;
  return (
    <main className="page">
      <DashboardPageHeader title="History" description={filter.id === 'unconfirmed'
        ? 'The provider did not confirm these changes. Check the affected account before retrying. Some changes may have taken effect.'
        : undefined} />
      <FilterLinks className="history-filters" label="Filter audit events" value={filter.id}
        options={AUDIT_FILTERS.map(item => ({ value: item.id, label: item.label, href: historyHref(item.id) }))} />
      <section className="card" aria-label="Audit events">
        {rows.length === 0 && paged ? (
          <Empty title="No events on this page" copy="Older events may have passed the history period of your plan." href={historyHref(filter.id)} action="Back to latest" />
        ) : rows.length === 0 && filter.id === 'all' ? (
          <Empty title="No activity yet" copy="Connections and changes will appear here." />
        ) : rows.length === 0 ? (
          <Empty title="No matching activity" copy="No retained events match this filter." href={historyHref('all')} action="Show all events" />
        ) : (
          <>
            <div className="card-head"><h2>{filter.id === 'all' ? 'Activity' : filter.label} <InfoTooltip label="About the history">Shows change previews, results from the ad platforms, connections and access updates. Read-only queries aren’t logged here.</InfoTooltip></h2><span className="card-note">{rows.length} {rows.length === 1 ? 'entry' : 'entries'} · {newerCursor ? 'Older activity' : 'Latest activity'}</span></div>
            <DataTable responsive className="compact-rows history-table" columns={['Time', 'Event', 'Provider', 'Summary', 'Actor']}>
                {rows.map((entry) => (
                  <tr key={entry.id}>
                    <DataCell label="Time" className="nowrap row-time"><time dateTime={new Date(entry.createdAt).toISOString()} title={formatDate(entry.createdAt)}>{formatRelative(entry.createdAt, now)}</time></DataCell>
                    <DataCell label="Event"><EventStatus entry={entry} cutOff={cutOff(entry.phase, entry.createdAt)} /></DataCell>
                    <DataCell label="Provider" className="row-logo"><Provider name={entry.provider} /></DataCell>
                    <DataCell label="Summary" className="row-body"><span className="row-text">{plain(entry.provider, entry.summary)}</span>{entry.event === 'applied' && isAdPlatform(entry.provider) && !['*', 'multiple'].includes(entry.accountId) ? <div className="impact-link"><Link prefetch={false} className="review-link" href={`/dashboard/briefing?change=${entry.id}`}>Compare results →</Link></div> : null}<Disclosure className="history-details" label={entry.steps && entry.steps.length > 1 ? `View ${entry.steps.length} steps` : 'Details'}>
                      {entry.steps && entry.steps.length > 1 ? <ol className="history-steps">
                        {entry.steps.map((step, index, steps) => <li key={index}>
                          <EventStatus entry={step} cutOff={index === steps.length - 1 && cutOff(step.phase, step.time)} /> · {step.key ? 'API key' : step.actor ? step.actor === currentUserId ? 'You' : step.name ?? 'Teammate' : 'Adport'}
                          <time dateTime={step.time}>{new Date(step.time).toISOString().replace('T', ' ').replace('Z', ' UTC')}</time>
                          {plain(entry.provider, step.summary)}
                        </li>)}
                      </ol> : null}
                      <dl className="history-meta">{plain(entry.provider, entry.summary) !== entry.summary ? <div><dt>Recorded as</dt><dd>{entry.summary}</dd></div> : null}<div><dt>Tool</dt><dd><code>{entry.tool}</code></dd></div><div><dt>{entry.provider === 'cloud' ? 'Target' : 'Account'}</dt><dd>{entry.accountId === 'multiple' ? 'Several accounts' : <code>{entry.accountId}</code>}</dd></div><div><dt>Time</dt><dd>{formatDate(entry.createdAt)}</dd></div></dl></Disclosure></DataCell>
                    <DataCell label="Actor" className="row-actor"><span className="history-actor">{entry.apiKeyId ? 'API key' : entry.actorUserId ? entry.actorUserId === currentUserId ? 'You' : entry.actorName ?? 'Teammate' : 'Adport'}</span></DataCell>
                  </tr>
                ))}
            </DataTable>
            {newerCursor || olderCursor ? <nav className="history-pagination" aria-label="Audit log pagination">
              {newerCursor ? <Link className="button secondary small" href={historyHref(filter.id)} prefetch={false}>Back to latest</Link> : null}
              <div className="row-actions">
                {newerCursor ? <Link className="button secondary small" href={historyHref(filter.id, 'newer', newerCursor)} prefetch={false}><PiArrowLeft aria-hidden="true" />Newer events</Link> : null}
                {olderCursor ? <Link className="button secondary small" href={historyHref(filter.id, 'older', olderCursor)} prefetch={false}>Older events<PiArrowRight aria-hidden="true" /></Link> : null}
              </div>
            </nav> : null}
          </>
        )}
      </section>
    </main>
  );
}
