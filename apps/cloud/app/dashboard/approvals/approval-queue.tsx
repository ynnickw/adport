import { PiCaretDown, PiCaretLeft, PiCaretRight } from 'react-icons/pi';
import type { Policy } from '@adport/core';
import { Empty, DashboardPageHeader } from '@/components/ui/ui';
import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { readableSummary } from '@/lib/dashboard/readable-summary';
import type { PendingOperationRow } from '@/lib/repository';
import type { TenantPrincipal } from '@/lib/types';
import { mayApprove } from '@/lib/brief/access';
import { accountKey } from '@/lib/connections/account-scope';
import { selectionAmounts } from '@/lib/runtime/selection-targets';
import { ApprovalSelection } from './approval-selection';
import { ApprovalTicket } from './approval-ticket';

/** Both arrows always keep their place, so the next one stays under the pointer. */
function Step({ href, label, children }: { href?: string; label: string; children: React.ReactNode }) {
  return href ? <Link prefetch={false} className="pager-step" href={href} aria-label={label} title={label}>{children}</Link>
    : <span className="pager-step" aria-hidden="true">{children}</span>;
}

function ReviewPager({ ordered, index }: { ordered: PendingOperationRow[]; index: number }) {
  const target = (position: number) => ordered[position] && '/dashboard/approvals?review=' + encodeURIComponent(ordered[position].id);
  // The server loads the latest 50.
  const position = `${index + 1} of ${ordered.length}${ordered.length >= 50 ? '+' : ''}`;
  return <nav className="review-pager" aria-label="Review changes">
    <span className="review-position">{position}</span>
    <details className="mobile-queue" key={ordered[index]!.id}>
      <summary><span className="queue-label">Review queue · </span>{position}<PiCaretDown aria-hidden="true" /></summary>
      <div>{ordered.map((item, i) => <Link key={item.id} prefetch={false} href={target(i)!} aria-current={index === i ? 'true' : undefined}>
        {item.preview ? readableSummary(item.preview.summary) : 'Review change'}
      </Link>)}</div>
    </details>
    <Step href={target(index - 1)} label="Previous change"><PiCaretLeft aria-hidden="true" /></Step>
    <Step href={target(index + 1)} label="Next change"><PiCaretRight aria-hidden="true" /></Step>
  </nav>;
}

export function ApprovalQueue({ selected, pending, projectId, policy, canApprove, role }: {
  selected?: string;
  pending: PendingOperationRow[];
  projectId: string;
  policy: Policy;
  canApprove: boolean;
  role?: TenantPrincipal['role'];
}) {
  const ordered = pending.filter(operation => operation.expiresAt.getTime() > Date.now()).sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime());
  const index = selected ? ordered.findIndex(row => row.id === selected) : 0, operation = ordered[index];
  const allowed = !!operation && mayApprove(policy, operation.operation.tool, role);
  const pager = operation && ordered.length > 1 ? <ReviewPager ordered={ordered} index={index} /> : undefined;
  const ticket = operation ? <section className="ticket-grid single-review" aria-label={`${ordered.length} pending ${ordered.length === 1 ? 'change' : 'changes'}`}>
      <ApprovalTicket key={operation.id} operation={operation} projectId={projectId} canApprove={canApprove && allowed} needsAdmin={!allowed} />
    </section> : <section className="card">
      {ordered.length ? <Empty title="This preview is no longer pending" href="/dashboard/approvals" action="Review next change" />
        : <Empty title="Nothing waiting for approval" copy="Changes your assistant previews will appear here." href="/dashboard/policies" action="View safeguards" />}
    </section>;
  const eligible = (row: PendingOperationRow) => canApprove && mayApprove(policy, row.operation.tool, role) && row.dashboardApproval === 'ready' && row.selectionKeys?.length;
  if (!operation || ordered.filter(eligible).length < 2) return <main className="page">
    <DashboardPageHeader title="Approvals" action={pager} />{ticket}
  </main>;
  return <ApprovalSelection key={projectId} projectId={projectId} pager={pager} rows={ordered.map(row => ({
    id: row.id, provider: row.provider, expires: row.expiresAt.getTime(), summary: readableSummary(row.preview.summary),
    account: row.accounts?.[accountKey(row.provider, row.operation.accountId)]?.name ?? row.operation.accountId,
    keys: eligible(row) ? row.selectionKeys : undefined, amounts: selectionAmounts(row.preview),
    warning: !!(row.preview.notes?.length || row.preview.coercions?.length || row.preview.review?.notices?.length),
    details: <ApprovalTicket operation={row} projectId={projectId} canApprove={false} embedded />,
  }))}>{ticket}</ApprovalSelection>;
}
