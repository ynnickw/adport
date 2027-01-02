import { Fragment } from 'react';
import { PiArrowRight, PiCheckCircle, PiInfo, PiShieldCheck, PiWarning } from 'react-icons/pi';
import type { PreviewItem, ReviewField } from '@adport/core';
import { formatDate, formatMoney } from '@/components/ui/ui';
import { ProviderLogo, providerLabel } from '@/components/connections/logos';
import { accountKey } from '@/lib/connections/account-scope';
import { PROVIDER_LABELS } from '@/lib/connections/providers';
import { amountLabel, readableCoercions, readableReview, sameSetting, type ReadableRow, type ReadableValue } from '@/lib/dashboard/readable-review';
import { readableSummary, readableText } from '@/lib/dashboard/readable-summary';
import type { PendingOperationRow } from '@/lib/repository';
import { ADMIN_APPROVAL_NOTE } from '@/lib/brief/access';
import { Disclosure } from '@/components/ui/controls';
import { ApproveButton } from './approve-button';

type Accounts = PendingOperationRow['accounts'];

// Previews live for minutes, so the remaining time is what a reviewer needs; the exact time sits in the tooltip.
function expiryLabel(expiresAt: Date, now = Date.now()): string {
  const minutes = Math.max(1, Math.round((expiresAt.getTime() - now) / 60_000));
  if (minutes < 120) return `in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' }).format(expiresAt);
}

const percentChange = (before: unknown, after: unknown) => {
  if (typeof before !== 'number' || typeof after !== 'number' || !before) return null;
  const change = (after - before) / before * 100;
  return `${change >= 0 ? '+' : ''}${change.toFixed(1)}%`;
};

const Value = ({ value }: { value: ReadableValue }) => Array.isArray(value)
  ? <ul className={value.length > 8 ? 'ticket-scroll' : undefined} {...(value.length > 8 ? { tabIndex: 0, 'aria-label': `${value.length} items` } : {})}>{value.map((item, index) => <li key={index}>{item}</li>)}</ul> : value;

function ChangeValues({ row: { before, after } }: { row: Pick<ReadableRow, 'before' | 'after'> }) {
  return <span className="ticket-values">
    {before !== undefined ? <><span><Value value={before} /></span><PiArrowRight aria-hidden="true" /><span className="sr-only"> to </span></> : null}
    <strong><Value value={after} /></strong>
  </span>;
}

/** What one change sets, in the words its platform uses for people. */
function Rows({ rows, className = '' }: { rows: ReadableRow[]; className?: string }) {
  if (!rows.length) return null;
  const long = rows.length > 14;
  return <dl className={`ticket-fields ${long ? 'ticket-scroll' : ''} ${className}`} {...(long ? { tabIndex: 0, 'aria-label': `${rows.length} values` } : {})}>
    {rows.map((row, index) => <div key={index}><dt>{row.label}</dt><dd><ChangeValues row={row} /></dd></div>)}
  </dl>;
}

const accountName = (accounts: Accounts, provider: string, accountId: string) => accounts?.[accountKey(provider, accountId)]?.name ?? `Account ${accountId}`;

/** Every change this approval covers. The list scrolls so 100 changes keep the approval within reach. */
function ChangeList({ items, totals, accounts }: { items: PreviewItem[]; totals: ReviewField[]; accounts: Accounts }) {
  const several = new Set(items.map(item => accountKey(item.provider, item.accountId))).size > 1;
  return <>
    {totals.map(total => {
      const delta = percentChange(total.before, total.after);
      return <p className="ticket-total" key={total.currency}>
        <span>{total.label}{total.currency ? ` · ${total.currency}` : ''}</span>
        <ChangeValues row={readableReview({ fields: [total] }).rows[0]!} />
        {delta ? <span className="diff-delta">{delta}</span> : null}
      </p>;
    })}
    <div className="ticket-changes" role="region" aria-label={`All ${items.length} changes`} tabIndex={0}>
      <ol>{items.map((item, index) => <li key={index}>
        <span className="provider-logo" title={providerLabel(item.provider)}><ProviderLogo name={item.provider} /></span>
        <div>
          <b>{item.subject}</b>
          {several ? <small>{providerLabel(item.provider)} · {accountName(accounts, item.provider, item.accountId)}</small> : null}
          {item.notices?.map(notice => <small key={notice}>{readableText(notice)}</small>)}
        </div>
        <div className="ticket-change-values">{readableReview({ fields: item.fields }).rows.map(row => <span key={row.label}>
          <small>{row.label}</small><ChangeValues row={row} />
        </span>)}</div>
      </li>)}</ol>
    </div>
  </>;
}

/** Where the change happens: the platform and the name people gave the account. */
function ChangeTarget({ operation: { provider, operation, accounts }, items }: { operation: PendingOperationRow; items?: PreviewItem[] }) {
  const platforms = [...new Set(items?.map(item => item.provider) ?? [])];
  if (platforms.length > 1) {
    const count = new Set(items!.map(item => accountKey(item.provider, item.accountId))).size;
    return <div className="ticket-target"><span className="provider-logos" aria-hidden="true">{platforms.slice(0, 4).map(name => <span className="provider-logo" key={name}><ProviderLogo name={name} /></span>)}</span>
      <p><strong>{platforms.length} platforms</strong><span>{count} accounts</span></p></div>;
  }
  const account = items?.[0] ?? { provider, accountId: operation.accountId }, known = Object.hasOwn(PROVIDER_LABELS, account.provider);
  const count = new Set(items?.map(item => accountKey(item.provider, item.accountId))).size;
  return <div className="ticket-target"><span className="provider-logo" aria-hidden="true"><ProviderLogo name={account.provider} /></span>
    <p><strong>{providerLabel(account.provider)}</strong><span>{!known ? 'This project' : count > 1 ? `${count} accounts` : accountName(accounts, account.provider, account.accountId)}</span></p></div>;
}

/** What to keep in mind, with the most important first. */
function Notes({ policy, warnings, notes, validated }: { policy: string[]; warnings: string[]; notes: string[]; validated?: string }) {
  if (!policy.length && !warnings.length && !notes.length && !validated) return null;
  return <ul className="ticket-notes">
    {warnings.map(note => <li className="ticket-warning" key={note}><PiWarning aria-hidden="true" />{note}</li>)}
    {policy.map(note => <li key={note}><PiShieldCheck aria-hidden="true" />{note}</li>)}
    {notes.map(note => <li key={note}><PiInfo aria-hidden="true" />{note}</li>)}
    {validated ? <li className="ticket-checked"><PiCheckCircle aria-hidden="true" />{validated}</li> : null}
  </ul>;
}

// One pending operation, drawn as the same preview ticket the adport.dev write-gate demo uses.
export function ApprovalTicket({ operation, projectId, canApprove, needsAdmin = false, focused = false, embedded = false }: {
  operation: PendingOperationRow;
  projectId: string;
  canApprove: boolean;
  needsAdmin?: boolean;
  focused?: boolean;
  embedded?: boolean;
}) {
  const { preview, accounts } = operation, items = preview?.items?.length ? preview.items : undefined;
  const deltas = items ? [] : preview?.budgetDeltas ?? [], review = items ? undefined : preview?.review;
  // One budget is shown large. Several are all listed, so the first one never passes for the whole request.
  const delta = deltas.length === 1 ? deltas[0] : undefined;
  const missing = deltas.filter(item => !review?.fields.some(field => field.format === 'money' && field.after === item.toMicros && sameSetting(field.label, item.target)));
  const fields = [...review?.fields ?? [], ...missing.map((item): ReviewField => ({ label: item.target, format: 'money', currency: item.currency, before: item.fromMicros, after: item.toMicros }))];
  const currency = delta?.currency ?? accounts?.[accountKey(operation.provider, operation.operation.accountId)]?.currency ?? undefined;
  const view = readableReview({
    fields, changes: items ? [] : preview?.changes, kind: operation.operation.kind, headline: preview?.summary, subject: review?.subject, currency, shown: delta && { label: delta.target, after: delta.toMicros },
    notices: [...new Set([...(preview?.review?.notices ?? []), ...(preview?.notes ?? [])])],
  });
  const platform = Object.hasOwn(PROVIDER_LABELS, operation.provider);
  const validated = !preview?.serverValidated ? undefined : items ? 'All platforms checked these changes and accept them.' : platform ? `${providerLabel(operation.provider)} checked this change and accepts it.` : undefined;
  const amount = (micros: number) => currency ? formatMoney(micros / 1e6, currency) : new Intl.NumberFormat('en', { maximumFractionDigits: 6 }).format(micros / 1e6);
  const change = delta ? percentChange(delta.fromMicros, delta.toMicros) : null;
  const note = operation.dashboardApproval === 'stale' ? 'Request a fresh preview to apply this change.'
    : !operation.dashboardApproval ? 'Confirm this on the Accounts page, where it was prepared.'
      : canApprove ? undefined : needsAdmin ? ADMIN_APPROVAL_NOTE : 'A project member with write access can approve this change.';
  return (
    <article className={items ? 'ticket ticket-bulk' : 'ticket'} id={`ticket-${operation.id}`} aria-labelledby={`summary-${operation.id}`}>
      <div className="ticket-body">
        <header className="ticket-head">
          <ChangeTarget operation={operation} items={items} />
          {!embedded && <span className="ticket-status"><i aria-hidden="true" />Not applied yet</span>}
        </header>
        <h2 className="ticket-summary" id={`summary-${operation.id}`}>{preview ? readableSummary(preview.summary) : 'Review change'}</h2>
        {items ? <ChangeList items={items} accounts={accounts} totals={preview!.review?.fields.filter(field => field.format === 'money') ?? []} /> : null}
        {delta ? (
          <p className="ticket-diff">
            <span className="diff-target">{amountLabel(delta.target)}</span>
            {delta.fromMicros !== undefined ? <><s>{amount(delta.fromMicros)}</s><span className="diff-arrow" aria-hidden="true" /><span className="sr-only">to</span></> : null}
            <strong>{amount(delta.toMicros)}</strong>
            {!currency ? <span className="status warn">Currency unavailable</span> : null}
            {change ? <span className="diff-delta">{change}</span> : null}
          </p>
        ) : null}
        {view.statements.length ? <ul className="ticket-statements">{view.statements.map(line => <li key={line}>{line}</li>)}</ul> : null}
        <Rows rows={view.rows} />
        {view.groups.map((group, index) => <Fragment key={index}>
          <h3 className="ticket-group">{group.title}</h3>
          {/* An ID stands here only when nothing else tells the items apart. */}
          <Rows rows={group.rows} />{group.rows.length ? null : <Rows rows={group.references} className="ticket-references" />}
        </Fragment>)}
        <Notes policy={readableCoercions(preview?.coercions ?? [])} warnings={view.warnings} notes={view.notes} validated={validated} />
        <Disclosure className="ticket-details" label="Technical details">
          <Rows className="ticket-references" rows={[...view.references, ...view.groups.flatMap(group => group.rows.length ? group.references.map(row => ({ ...row, label: `${group.title} · ${row.label}` })) : []), ...(platform ? [{ label: 'Account ID', after: operation.operation.accountId }] : []),
            { label: 'Operation ID', after: operation.id }, { label: 'Tool', after: operation.operation.tool }]} />
          {view.technical.length ? <ul className="ticket-technical">{view.technical.map(note => <li key={note}>{note}</li>)}</ul> : null}
          {preview?.changes.length ? <ul className="ticket-lines">{preview.changes.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
        </Disclosure>
      </div>
      {/* The inner box stays in view while a long change scrolls beside it. */}
      {!embedded && <footer className="ticket-stub"><div>
        <p className="ticket-ttl">Expires <time dateTime={operation.expiresAt.toISOString()} title={formatDate(operation.expiresAt)}>{expiryLabel(operation.expiresAt)}</time></p>
        {operation.createdByName ? <p className="ticket-author">Requested by {operation.createdByName}</p> : null}
        {operation.dashboardApproval === 'ready' && canApprove
          ? <ApproveButton key={operation.id} projectId={projectId} pendingId={operation.id} showReceipt={focused} />
          : null}
        {note ? <p className="ticket-note">{note}</p> : null}
      </div></footer>}
    </article>
  );
}
