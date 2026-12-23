'use client';

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { PiArrowsClockwise, PiBookOpenText, PiClipboardText, PiNotePencil, PiPencilSimple, PiPlus, PiShieldCheck, PiStack, PiTarget, PiTrash, PiWallet } from 'react-icons/pi';
import type { BriefView } from '@adport/core';
import { ProviderLogo, providerLabel } from '@/components/connections/logos';
import { AgentPromptDialog, SetupButton } from '@/components/dashboard/agent-prompt';
import { DashboardLink } from '@/components/dashboard/dashboard-navigation';
import type { Mutate, ProjectAccount } from '@/components/dashboard/project-form';
import { Button, Disclosure, Input, Spinner, Textarea } from '@/components/ui/controls';
import { Notice } from '@/components/ui/feedback';
import { InfoTooltip } from '@/components/ui/info-tooltip';
import { useToast } from '@/components/ui/toast';
import { DashboardPageHeader } from '@/components/ui/ui';
import { useConfirm } from '@/components/ui/use-confirm';
import { longDate, money, monthName, PACE_STATUS } from '@/lib/brief/options';
import { formatMetric, METRIC_LABELS } from '@/lib/monitoring/options';
import { BackgroundDialog, BudgetsDialog, GoalsDialog, RulesDialog } from './brief-dialogs';

type Budget = BriefView['budgets'][number];
type Form = 'budgets' | 'goals' | 'rules' | 'background' | 'agent';
const NOTES_SHOWN = 10;

/** Rendered in the project's time zone, so server and browser agree. */
const when = (value: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone, timeZoneName: 'short' }).format(new Date(value));

function agentPrompt(projectId: string, canEditRules: boolean) {
  return [
    `Use Adport MCP to fill in the project brief for project ${projectId}. Never change my campaigns.`,
    'Use projects_list when available and pass project_id where supported. Read brief_get first and keep what is already there. Check the ad accounts and their currencies with accounts_list.',
    'Use the client documents I share in this chat. Ask me for anything that is missing: what the business sells and to whom, goals with numbers, monthly budgets, words our ads must not contain, how campaigns are named, and dates without changes. Do not guess any value.',
    'Preview brief_save, and brief_rules_save for budgets and rules, without pending_operation_id. Show me every value and wait for my explicit approval. Then repeat the same arguments with the returned pending_operation_id.',
    `${canEditRules ? 'I approve' : 'A project owner or admin approves'} brief_rules_save in the Adport dashboard. Afterwards verify the result with brief_get.`,
  ].join('\n\n');
}

export function BriefManager({ projectId, userEmail, brief, accounts, members, canEdit, canEditRules, emailReady, checkEveryHours }: {
  projectId: string; userEmail: string; brief: BriefView; accounts: ProjectAccount[]; members: string[];
  canEdit: boolean; canEditRules: boolean; emailReady: boolean; checkEveryHours: number;
}) {
  const router = useRouter(), toast = useToast();
  const [confirm, confirmation] = useConfirm();
  const [form, setForm] = useState<Form>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const { budgets, goals, rules, notes } = brief;

  // The first reading of a new budget arrives shortly after it was saved.
  const waiting = budgets.some(budget => budget.status === 'pending');
  useEffect(() => {
    if (!waiting) return;
    let attempt = 0, timer: ReturnType<typeof setTimeout>;
    const next = () => { timer = setTimeout(() => { router.refresh(); if (++attempt < 7) next(); }, Math.min(30_000, 3_000 * 2 ** attempt)); };
    next();
    return () => clearTimeout(timer);
  }, [waiting, router]);

  async function send(body: Record<string, unknown>): Promise<{ message?: string; error?: string }> {
    try {
      const response = await fetch('/api/dashboard/brief?' + new URLSearchParams({ projectId }), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await response.json() as { message?: string; error?: string };
      if (response.ok) return { message: data.message ?? 'Saved.' };
      if (response.status === 409) router.refresh();
      return { error: response.status === 409 ? 'Someone changed the brief while this was open. Close this window to load the latest version, then repeat your change.' : data.error ?? 'The change was not saved. Try again.' };
    } catch { return { error: 'The connection was interrupted. Refresh the page to see whether the change was saved.' }; }
  }
  const mutate: Mutate = async body => {
    const { message, error } = await send(body);
    if (error) return error;
    toast(message!);
    router.refresh();
    return undefined;
  };
  async function act(key: string, body: Record<string, unknown>) {
    setBusy(key); setError(undefined);
    setError(await mutate(body));
    setBusy(undefined);
  }

  const [year, month, today] = brief.today.split('-').map(Number) as [number, number, number];
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const target = (item: { provider: string | null; ad_account_id: string | null }) => !item.provider ? 'All platforms' : item.ad_account_id
    ? accounts.find(account => account.provider === item.provider && account.accountId === item.ad_account_id)?.name ?? item.ad_account_id : providerLabel(item.provider);
  const logo = (provider: string | null) => provider
    ? <span className="provider-logo" role="img" aria-label={providerLabel(provider)} title={providerLabel(provider)}><ProviderLogo name={provider} /></span>
    : <span className="provider-logo"><PiStack aria-hidden="true" /></span>;
  const edit = (allowed: boolean, kind: Form, label: string, empty: boolean) => allowed
    ? <Button type="button" className="button secondary small" aria-label={`${empty ? 'Add' : 'Edit'} ${label}`} onClick={event => { event.currentTarget.focus({ preventScroll: true }); setForm(kind); }}>
      {empty ? <PiPlus aria-hidden="true" /> : <PiPencilSimple aria-hidden="true" />} {empty ? 'Add' : 'Edit'}</Button> : null;
  const props = { brief, accounts, members, userEmail, mutate, onClose: () => setForm(undefined) };
  const hasRules = rules.blocked_words.length > 0 || rules.campaign_name_pattern !== null || rules.freezes.length > 0;
  const readOnly = canEdit && !canEditRules;

  return <>
    <DashboardPageHeader title="Project brief" action={canEdit ? <SetupButton primary={!brief.configured} onClick={() => setForm('agent')} /> : undefined} />
    {confirmation}
    {error ? <Notice tone="error" className="monitoring-notice">{error}</Notice> : null}
    {rules.active_freeze ? <Notice className="monitoring-notice"><strong>Ad changes frozen through {longDate(rules.active_freeze.end)}.</strong> {rules.active_freeze.reason}. You can still pause ads or lower budgets.</Notice> : null}
    {readOnly ? <Notice className="monitoring-notice">You can edit the background, goals and notes. Budgets and rules are managed by project owners and admins.</Notice> : null}

    <Card id="budgets" icon={<PiWallet aria-hidden="true" />} title="Monthly budgets" note={`${monthName(brief.today.slice(0, 7))} · Day ${today} of ${days}`}
      help={`The marker shows today. The daily target divides the remaining budget across the rest of the month. The lighter bar projects month-end spend from the last seven complete days. Open a row for daily figures. Adport checks every ${checkEveryHours} hours in ${brief.time_zone}.`}
      actions={<>
        {canEdit && budgets.length ? <Button type="button" className="button secondary small brief-refresh" aria-label={busy === 'check' ? 'Checking…' : 'Check now'} title="Check now" disabled={busy === 'check'} aria-busy={busy === 'check'} onClick={() => void act('check', { action: 'check_budgets' })}>
          {busy === 'check' ? <Spinner /> : <PiArrowsClockwise aria-hidden="true" />} <span>{busy === 'check' ? 'Checking…' : 'Check now'}</span></Button> : null}
        {edit(canEditRules, 'budgets', 'monthly budgets', !budgets.length)}
      </>}>
      {budgets.length ? <>
        <div className="brief-columns" aria-hidden="true"><span>Monthly limit</span><span>Spent</span><span>Projected</span><span>Status</span></div>
        <ul className="brief-budgets">{budgets.map(budget => <BudgetRow key={`${budget.provider} ${budget.ad_account_id} ${budget.currency}`} budget={budget} name={target(budget)} logo={logo(budget.provider)} timeZone={brief.time_zone} />)}</ul>
        <div className="brief-foot">
          <p>{rules.block_over_budget ? 'Adport blocks increases to daily budgets that would exceed the monthly limit.' : 'Adport warns when an increase would exceed the monthly budget.'}{' '}
            {!emailReady ? 'Email delivery is unavailable.'
              : rules.budget_recipients.length ? `Budget alerts go to ${rules.budget_recipients.join(', ')}.` : 'Budget emails are off.'}</p>
          {!canEditRules && rules.budget_recipients.includes(userEmail) ? <Button type="button" className="link-button" disabled={busy === 'leave'} onClick={() => void act('leave', { action: 'leave_budget_emails' })}>Stop my emails</Button> : null}
        </div>
      </> : <p className="brief-none">Track spend by account or platform and get alerts when it’s off target.</p>}
    </Card>

    <div className="brief-grid">
      <Card id="goals" icon={<PiTarget aria-hidden="true" />} title="Goals" actions={edit(canEdit, 'goals', 'goals', !goals.length)}>
        {goals.length ? <ul className="brief-list">{goals.map(goal => <li key={`${goal.metric} ${goal.target} ${goal.provider} ${goal.ad_account_id}`}>
          <div className="monitoring-identity">{logo(goal.provider)}<div>
            <strong>{METRIC_LABELS[goal.metric]} {goal.target === 'at_most' ? 'at most' : 'at least'} {formatMetric(goal.metric, goal.value, goal.currency)}</strong>
            <div className="cell-sub">{target(goal)}</div>
          </div></div>
        </li>)}</ul> : <p className="brief-none">Set targets for your assistants, like a cost per conversion below €40.</p>}
      </Card>

      <Card id="rules" icon={<PiShieldCheck aria-hidden="true" />} title="Rules for ad changes" actions={edit(canEditRules, 'rules', 'rules', !hasRules)}
        help="Adport checks these rules when a change is previewed and again when it is applied. Changes that break a rule are blocked, whoever approves them. They do not apply to changes made directly on an ad platform.">
        {hasRules ? <dl className="brief-rules">
          <div><dt>Blocked words</dt><dd>{rules.blocked_words.length ? <ul className="brief-words">{rules.blocked_words.map(word => <li key={word}>{word}</li>)}</ul> : 'None'}</dd></div>
          <div><dt>Campaign names</dt><dd>{rules.campaign_name_pattern ? <code>{rules.campaign_name_pattern}</code> : 'Any name'}</dd></div>
          <div><dt>Change freezes</dt><dd>{rules.freezes.length ? <ul>{rules.freezes.map(freeze => <li key={`${freeze.start} ${freeze.end} ${freeze.reason}`}>
            {freeze.start === freeze.end ? longDate(freeze.start) : `${longDate(freeze.start)} to ${longDate(freeze.end)}`}
            <span className="cell-sub">{freeze.reason}{freeze.end < brief.today ? ' (ended)' : ''}</span></li>)}</ul> : 'None'}</dd></div>
        </dl> : <p className="brief-none">Block words, set campaign naming rules or freeze changes on specific dates.</p>}
      </Card>
    </div>

    <Card id="background" icon={<PiBookOpenText aria-hidden="true" />} title="Background" actions={edit(canEdit, 'background', 'background', !brief.about && !brief.guidance)}>
      {brief.about || brief.guidance ? <dl className="brief-texts">
        {brief.about ? <div><dt>About the business</dt><dd>{brief.about}</dd></div> : null}
        {brief.guidance ? <div><dt>Working preferences</dt><dd>{brief.guidance}</dd></div> : null}
      </dl> : <p className="brief-none">Describe the business, its customers and how you want your assistants to work.</p>}
    </Card>

    <Notes {...{ brief, canEdit, busy }} notes={notes} mutate={mutate} onDelete={async note => {
      if (await confirm({ title: 'Delete note?', description: `“${note.text.length > 120 ? note.text.slice(0, 120).trimEnd() + '…' : note.text}” is deleted for everyone in this project.`, confirmLabel: 'Delete note' })) await act(note.id, { action: 'delete_note', note_id: note.id });
    }} />

    {form === 'budgets' ? <BudgetsDialog {...props} /> : form === 'goals' ? <GoalsDialog {...props} /> : form === 'rules' ? <RulesDialog {...props} />
      : form === 'background' ? <BackgroundDialog {...props} /> : form === 'agent' ? <AgentPromptDialog prompt={agentPrompt(projectId, canEditRules)} backLabel="Back to brief" onBack={props.onClose} icon={<PiClipboardText aria-hidden="true" />}
        intro="Paste the prompt into a chat with an agent that has Adport write access. Attach any client documents you want it to use."
        help="The prompt includes your project ID. Copying won’t save changes.">
        <strong>You review every change</strong>
        <p>Your agent reads the brief, asks for missing details and shows you what it plans to save.</p>
      </AgentPromptDialog> : null}
  </>;
}

function Card({ id, icon, title, note, help, actions, children }: { id: string; icon: ReactNode; title: string; note?: string; help?: string; actions?: ReactNode; children: ReactNode }) {
  return <section className="card monitoring-card brief-card" id={id} aria-labelledby={`${id}-heading`}>
    <div className="card-head">
      <div className="monitoring-heading">{icon}<h2 id={`${id}-heading`}>{title}</h2>{help ? <InfoTooltip label={`About ${title.toLowerCase()}`}>{help}</InfoTooltip> : null}</div>
      <span className="card-note">{note}</span>
      <div className="brief-actions">{actions}</div>
    </div>
    {children}
  </section>;
}

const percent = (part: number, whole: number) => Math.round(part / whole * 100);

function BudgetRow({ budget, name, logo, timeZone }: { budget: Budget; name: string; logo: ReactNode; timeZone: string }) {
  const [label, tone] = PACE_STATUS[budget.status];
  const { amount, spent, projected, currency } = budget;
  const width = (value: number) => `${Math.min(100, value / amount * 100)}%`;
  const checked = budget.checked_at && when(budget.checked_at, timeZone);
  const stale = budget.status === 'error';
  const amountOrNA = (value: number | null) => value === null ? 'N/A' : money(value, currency);
  const identity = <span className="monitoring-identity">{logo}<span><strong>{name}</strong><span className="cell-sub">{money(amount, currency)} a month</span></span></span>;
  const status = <span className={`status ${tone}`}>{label}</span>;
  return <li className="brief-budget">
    {spent !== null && projected !== null ? <Disclosure className="brief-reading" label={<span className="brief-summary">
      {identity}
      <span className="brief-spent">
        <span className="brief-caption">Spent</span>
        <strong>{money(spent, currency)}</strong> <span className="brief-percent">{percent(spent, amount)}%</span>
        <span className="brief-bar" data-tone={stale ? 'neutral' : tone || 'ok'} role="img" aria-label={`${percent(spent, amount)}% of the budget is spent and ${percent(projected, amount)}% is projected, with ${budget.month_elapsed_pct}% of the month over`}>
          <span className="brief-bar-projected" style={{ width: width(projected) }} /><span className="brief-bar-spent" style={{ width: width(spent) }} />
          <i style={{ left: `${budget.month_elapsed_pct}%` }} />
        </span>
      </span>
      <span className="brief-projected"><span className="brief-caption">Projected</span><strong>{money(projected, currency)}</strong></span>
      {status}
    </span>}>
      <dl className="brief-daily">
        <div><dt>Daily average</dt><dd>{amountOrNA(budget.daily_average)}</dd></div>
        <div><dt>Daily target</dt><dd>{amountOrNA(budget.daily_target)}</dd></div>
        {checked && !stale ? <div><dt>Last checked</dt><dd>{checked}</dd></div> : null}
      </dl>
    </Disclosure> : <div className="brief-summary brief-unavailable">{identity}{status}</div>}
    {budget.status === 'pending' && spent === null ? <p className="cell-sub" role="status">Reading this month’s spend. This can take a minute.</p> : null}
    {budget.status_detail || (stale && checked) ? <p className="cell-sub">{budget.status_detail}{budget.status === 'no_accounts' ? <> <DashboardLink className="link-button" href="/dashboard/accounts">View accounts</DashboardLink></> : null}
      {stale && checked ? ` Last reading ${checked}.` : null}</p> : null}
  </li>;
}

function Notes({ brief, notes, canEdit, busy, mutate, onDelete }: { brief: BriefView; notes: BriefView['notes']; canEdit: boolean; busy?: string; mutate: Mutate; onDelete: (note: BriefView['notes'][number]) => Promise<void> }) {
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState(''), [date, setDate] = useState(brief.today), [saving, setSaving] = useState(false), [error, setError] = useState<string>();
  const [search, setSearch] = useState(''), [all, setAll] = useState(false);
  const found = notes.filter(note => note.text.toLowerCase().includes(search.trim().toLowerCase()));
  const shown = all || search ? found : found.slice(0, NOTES_SHOWN);
  async function add(event: FormEvent) {
    event.preventDefault();
    setSaving(true); setError(undefined);
    const failure = await mutate({ action: 'add_note', note: { text: text.trim(), date } });
    setSaving(false);
    if (failure) setError(failure); else { setText(''); setDate(brief.today); setSearch(''); setWriting(false); }
  }
  return <Card id="notes" icon={<PiNotePencil aria-hidden="true" />} title="Notes" note={notes.length ? `${brief.notes_total} ${brief.notes_total === 1 ? 'note' : 'notes'}` : undefined}
    actions={canEdit ? <Button type="button" className="button secondary small" aria-expanded={writing} disabled={saving} onClick={() => setWriting(!writing)}>
      {writing ? 'Close' : <><PiPlus aria-hidden="true" /> {text ? 'Resume note' : 'Add note'}</>}</Button> : null}
    help="Assistants read the latest notes and can search all of them. They can also add notes after you confirm.">
    {canEdit && writing ? <form className="brief-note-form" onSubmit={event => void add(event)}>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Textarea autoFocus disabled={saving} aria-label="New note" rows={2} maxLength={1000} placeholder="What did you decide, and why?" value={text} onChange={event => setText(event.target.value)} />
      <div><Input type="date" disabled={saving} aria-label="Date of the note" required value={date} onChange={event => setDate(event.target.value)} />
        <Button type="submit" className="button small" pending={saving} pendingLabel="Adding…" disabled={!text.trim() || !date}>Add note</Button></div>
    </form> : null}
    {notes.length > NOTES_SHOWN ? <div className="brief-note-search"><Input type="search" aria-label="Search notes" placeholder="Search notes" value={search} onChange={event => setSearch(event.target.value)} /></div> : null}
    {shown.length ? <ul className="brief-list brief-notes">{shown.map(note => <li key={note.id}>
      <div><p>{note.text}</p><div className="cell-sub">{longDate(note.date)}{note.author ? ` · ${note.author}` : ''}</div></div>
      {canEdit ? <Button type="button" className="icon-button" aria-label={`Delete note from ${longDate(note.date)}`} disabled={busy === note.id} onClick={event => { event.currentTarget.focus({ preventScroll: true }); void onDelete(note); }}>
        {busy === note.id ? <Spinner /> : <PiTrash aria-hidden="true" />}</Button> : null}
    </li>)}</ul> : writing && !search ? null : <p className="brief-none">{search ? 'No note contains this text.' : 'Keep a record of decisions and results for your team and assistants.'}</p>}
    {shown.length < found.length ? <div className="brief-foot"><Button type="button" className="link-button" onClick={() => setAll(true)}>Show all {found.length} notes</Button></div> : null}
  </Card>;
}
