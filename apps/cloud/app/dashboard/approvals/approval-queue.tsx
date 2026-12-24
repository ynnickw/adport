import { PiArrowRight } from 'react-icons/pi';
import { approvesInDashboard, fieldLabel, type Policy, type PreviewItem, type ReviewField } from '@adport/core';
import { Empty, DashboardPageHeader, Provider, formatDate, formatMoney, formatNumber } from '@/components/ui/ui';
import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { ProviderLogo, providerLabel } from '@/components/connections/logos';
import { PROVIDER_LABELS } from '@/lib/connections/providers';
import type { PendingOperationRow } from '@/lib/repository';
import type { TenantPrincipal } from '@/lib/types';
import { ADMIN_APPROVAL_NOTE, mayApprove, RULES_TOOL } from '@/lib/brief/access';
import { Disclosure } from '@/components/ui/controls';
import { ApproveButton } from './approve-button';

// Previews live for minutes, so the remaining time is what a reviewer needs; the exact time sits in the tooltip.
function expiryLabel(expiresAt: Date, now = Date.now()): string {
  const minutes = Math.max(1, Math.round((expiresAt.getTime() - now) / 60_000));
  if (minutes < 120) return `in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' }).format(expiresAt);
}

// Provider summaries count money in micros; show amounts the way people read them.
function readableSummary(summary: string, currency?: string): string {
  const money = (micros: string) => currency ? formatMoney(Number(micros) / 1e6, currency) : `${new Intl.NumberFormat('en', { maximumFractionDigits: 6 }).format(Number(micros) / 1e6)} (currency unavailable)`;
  // Only numbers the summary labels as micros; IDs and counts stay untouched.
  return summary
    .replace(/(\d+) → (\d+) micros\b/g, (_, from: string, to: string) => `${money(from)} → ${money(to)}`)
    .replace(/(\d+) micros\b/g, (_, value: string) => money(value));
}

function fieldValue(field: ReviewField, value: unknown): string {
  if (field.format === 'money' && typeof value === 'number') return field.currency ? formatMoney(value / 1e6, field.currency) : `${formatNumber(value / 1e6)} (currency unavailable)`;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value) && value.every(item => typeof item === 'string' || typeof item === 'number')) return value.length ? value.join(', ') : 'None';
  return typeof value === 'string' || typeof value === 'number' ? String(value) : JSON.stringify(value) ?? 'None';
}

function percentChange({ before, after }: ReviewField): string | null {
  if (typeof before !== 'number' || typeof after !== 'number' || !before) return null;
  const change = (after - before) / before * 100;
  return `${change >= 0 ? '+' : ''}${change.toFixed(1)}%`;
}

function ChangeValues({ field }: { field: ReviewField }) {
  return <span className="ticket-values">
    {field.before !== undefined ? <><span>{fieldValue(field, field.before)}</span><PiArrowRight aria-hidden="true" /><span className="sr-only"> to </span></> : null}
    <strong>{fieldValue(field, field.after)}</strong>
  </span>;
}

/** What one change sets, in the words its platform uses for people. */
function ReviewFields({ fields }: { fields: ReviewField[] }) {
  return <dl className="ticket-fields">{fields.map((field, index) => <div key={index}><dt>{field.label}</dt><dd><ChangeValues field={field} /></dd></div>)}</dl>;
}

/** Every change this approval covers. The list scrolls so 100 changes keep the approval within reach. */
function ChangeList({ items, totals }: { items: PreviewItem[]; totals: ReviewField[] }) {
  const accounts = new Set(items.map(item => `${item.provider}:${item.accountId}`)).size;
  return <>
    {totals.map(total => {
      const delta = percentChange(total);
      return <p className="ticket-total" key={total.currency}>
        <span>{total.label}{total.currency ? ` · ${total.currency}` : ''}</span>
        <ChangeValues field={total} />
        {delta ? <span className="diff-delta">{delta}</span> : null}
      </p>;
    })}
    <div className="ticket-changes" role="region" aria-label={`All ${items.length} changes`} tabIndex={0}>
      <ol>{items.map((item, index) => <li key={index}>
        <span className="provider-logo" title={providerLabel(item.provider)}><ProviderLogo name={item.provider} /></span>
        <div>
          <b>{item.subject}</b>
          {accounts > 1 ? <small>{providerLabel(item.provider)} account {item.accountId}</small> : null}
          {item.notices?.map(notice => <small key={notice}>{notice}</small>)}
        </div>
        <div className="ticket-change-values">{item.fields.map(field => <span key={field.label}>
          <small>{field.label}</small><ChangeValues field={field} />
        </span>)}</div>
      </li>)}</ol>
    </div>
  </>;
}

function ChangeSource({ provider, items }: { provider: string; items?: PreviewItem[] }) {
  const platforms = [...new Set(items?.map(item => item.provider) ?? [])];
  if (platforms.length > 1) return <span className="provider"><span className="provider-logos" aria-hidden="true">{platforms.slice(0, 4).map(name =>
    <span className="provider-logo" key={name}><ProviderLogo name={name} /></span>)}</span>{platforms.length} platforms</span>;
  return Object.hasOwn(PROVIDER_LABELS, provider) ? <Provider name={provider} /> : <span className="provider">Adport</span>;
}

// One pending operation, drawn as the same preview ticket the adport.dev write-gate demo uses.
export function ApprovalTicket({ operation, projectId, canApprove, needsAdmin = false, focused = false }: {
  operation: PendingOperationRow;
  projectId: string;
  canApprove: boolean;
  needsAdmin?: boolean;
  focused?: boolean;
}) {
  const preview = operation.preview, items = preview?.items?.length ? preview.items : undefined;
  const deltas = items ? [] : preview?.budgetDeltas ?? [], review = items ? undefined : preview?.review;
  // One budget is shown large. Several are all listed, so the first one never passes for the whole request.
  const delta = deltas.length === 1 ? deltas[0] : undefined;
  const isDelta = (field: ReviewField, { toMicros }: { toMicros: number }) => field.format === 'money' && field.after === toMicros;
  const reviewed = review?.fields.filter(field => !delta || !isDelta(field, delta)) ?? [];
  const fields = [...reviewed, ...(delta ? [] : deltas.filter(item => !reviewed.some(field => isDelta(field, item))).map((item): ReviewField =>
    ({ label: item.target, format: 'money', currency: item.currency, before: item.fromMicros, after: item.toMicros })))];
  // The large amount already says what a line with only this budget says. The line stays under Technical details.
  const [before = '', ...after] = preview?.changes.length === 1 ? preview.changes[0]!.split('→') : [];
  const repeated = delta?.fromMicros !== undefined && after.length === 1 && before.startsWith('~') && /budget|\bcap\b/i.test(before);
  const lines = items || reviewed.length || repeated ? [] : preview?.changes ?? [], validated = preview?.serverValidated && (items || Object.hasOwn(PROVIDER_LABELS, operation.provider));
  const currency = delta?.currency;
  const budgetAmount = (micros: number) => currency ? formatMoney(micros / 1e6, currency) : new Intl.NumberFormat('en', { maximumFractionDigits: 6 }).format(micros / 1e6);
  const change = delta?.fromMicros ? ((delta.toMicros - delta.fromMicros) / delta.fromMicros) * 100 : null;
  return (
    <article className={items ? 'ticket ticket-bulk' : 'ticket'} id={`ticket-${operation.id}`} aria-labelledby={`summary-${operation.id}`}>
      <header className="ticket-head">
        <span className="ticket-status"><i aria-hidden="true" />{focused ? 'Change preview' : 'Preview, not applied'}</span>
        <ChangeSource provider={operation.provider} items={items} />
      </header>
      <h2 className="ticket-summary" id={`summary-${operation.id}`} title={preview?.summary}>{preview ? readableSummary(preview.summary, currency) : operation.operation.tool}</h2>
      {operation.operation.accountId !== 'multiple' && Object.hasOwn(PROVIDER_LABELS, operation.provider)
        ? <p className="ticket-account">Account <span>{operation.operation.accountId}</span></p> : null}
      {items ? <ChangeList items={items} totals={preview!.review?.fields.filter(field => field.format === 'money') ?? []} /> : null}
      {delta ? (
        <p className="ticket-diff">
          {delta.fromMicros !== undefined ? <><s>{budgetAmount(delta.fromMicros)}</s><span className="diff-arrow" aria-hidden="true" /><span className="sr-only">to</span></> : null}
          <strong>{budgetAmount(delta.toMicros)}</strong>
          {!currency ? <span className="status warn">Currency unavailable</span> : null}
          {change !== null ? <span className="diff-delta">{change >= 0 ? '+' : ''}{change.toFixed(1)}%</span> : null}
          <span className="diff-target">{fieldLabel(delta.target)}</span>
        </p>
      ) : null}
      {fields.length ? <ReviewFields fields={fields} /> : null}
      {lines.length || validated ? <ul className="ticket-checks">
        {lines.map((line) => <li key={line}>{line}</li>)}
        {validated ? <li>{items ? 'All platforms validated these changes in a dry run.' : `${providerLabel(operation.provider)} validated the request in dry run`}</li> : null}
      </ul> : null}
      {preview?.coercions.length ? <p className="ticket-coercion"><strong>Changed by policy</strong>{preview.coercions.join('; ')}</p> : null}
      {[...new Set([...(preview?.review?.notices ?? []), ...(preview?.notes ?? [])])].map(note => <p className="ticket-coercion" key={note}>{note}</p>)}
      <footer className="ticket-stub">
        <p className="ticket-ttl">{operation.createdByName ? `Requested by ${operation.createdByName} · ` : null}Expires <time dateTime={operation.expiresAt.toISOString()} title={formatDate(operation.expiresAt)}>{expiryLabel(operation.expiresAt)}</time></p>
        {operation.dashboardApproval === 'ready' && canApprove
          ? <ApproveButton key={operation.id} projectId={projectId} pendingId={operation.id} showReceipt={focused} />
          : null}
        {operation.dashboardApproval === 'ready' && !canApprove && needsAdmin ? <p className="ticket-note">{ADMIN_APPROVAL_NOTE}</p> : null}
        {operation.dashboardApproval === 'stale' ? <p className="ticket-note">Request a fresh preview to apply this change.</p> : null}
        <Disclosure className="ticket-details" label="Technical details">
          <div className="ticket-token"><span>Operation ID</span><code>{operation.id}</code></div>
          <p className="ticket-note"><code>{operation.operation.tool}</code></p>
          {reviewed.length || repeated ? <ul className="ticket-lines">{preview!.changes.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
        </Disclosure>
      </footer>
    </article>
  );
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
  const index = selected ? ordered.findIndex(row => row.id === selected) : 0;
  const target = (position: number) => '/dashboard/approvals?review=' + encodeURIComponent(ordered[position]!.id);
  // Project rules are always approved here, other changes only when the policy asks for it.
  const dashboardRequired = approvesInDashboard(policy), adminsOnly = policy.dashboard_approvers === 'admins';
  const here = ordered.filter(operation => operation.dashboardApproval).length;
  const operation = ordered[index];
  const standard = dashboardRequired && operation?.dashboardApproval === 'ready' && canApprove
    && mayApprove(policy, operation.operation.tool, role) && pending.length < 50;
  return (
    <main className="page">
      <DashboardPageHeader title="Approvals" description={standard ? 'Review and hold to apply each change.' : undefined} />
      {ordered.length === 0 ? (
        <section className="card">
          <Empty title="Nothing waiting for approval" copy="Changes your assistant previews will appear here." href="/dashboard/policies" action="View safeguards" />
        </section>
      ) : (
        <section aria-label={`${ordered.length} pending operations`}>
          {!standard && <div className="approval-intro"><div>
            <strong>{dashboardRequired || here === ordered.length ? 'Dashboard approval required' : here ? 'Approve here or in your assistant' : 'Approve in your assistant'}</strong>
            <p>{dashboardRequired || here === ordered.length ? canApprove && mayApprove(policy, '', role) ? 'Review each proposed change before applying it.'
              : adminsOnly ? 'A project owner or admin can approve these changes.' : 'A project member with write access can approve these changes.'
              : here ? 'Project rules are approved here. For the other changes, return to the conversation that created the preview.'
                : 'Return to the conversation that created the preview to approve or decline.'}</p>
          </div>
            <span className="card-note">{pending.length === 50 ? `${ordered.length} shown · latest 50 loaded` : `${ordered.length} awaiting review`}</span></div>}
          {!operation ? <Empty title="This preview is no longer pending" href="/dashboard/approvals" action="Review next change" /> : <>
          {ordered.length > 1 && <nav className="review-pager" aria-label="Review changes">
            {index > 0 && <Link prefetch={false} href={target(index - 1)}>← Previous</Link>}
            <span className="review-position">{index + 1} of {ordered.length}</span>
            <details className="mobile-queue" key={operation.id}>
              <summary>Review queue · {index + 1} of {ordered.length}</summary>
              <div>{ordered.map((item, i) => <Link key={item.id} prefetch={false} href={target(i)} aria-current={index === i ? 'true' : undefined}>
                {item.preview?.summary ?? item.operation.tool}
              </Link>)}</div>
            </details>
            {index + 1 < ordered.length && <Link prefetch={false} href={target(index + 1)}>Next →</Link>}
          </nav>}
          <div className="ticket-grid single-review">
            <ApprovalTicket key={operation.id} operation={operation} projectId={projectId} canApprove={canApprove && mayApprove(policy, operation.operation.tool, role)}
              needsAdmin={!mayApprove(policy, operation.operation.tool, role) && !adminsOnly} />
          </div></>}
        </section>
      )}
    </main>
  );
}
