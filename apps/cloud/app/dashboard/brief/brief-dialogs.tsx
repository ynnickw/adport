'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import type { BriefBudget, BriefFreeze, BriefGoal, BriefView, MetricName } from '@adport/core';
import { PiPlus, PiStack, PiTrash } from 'react-icons/pi';
import { outcomes } from './brief-draft';
import { providerLabel } from '@/components/connections/logos';
import { accountBrand, accountKey, accountOptions, FormActions, Recipients, TimeZoneInput, useSubmit, type Mutate, type ProjectAccount } from '@/components/dashboard/project-form';
import { Button, Checkbox, Input, Textarea } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/feedback';
import { Select, type SelectOption } from '@/components/ui/select';
import { Field } from '@/components/ui/ui';
import { isMoney, METRIC_LABELS } from '@/lib/monitoring/options';
import { isTimeZone } from '@/lib/monitoring/timing';

interface Props { brief: BriefView; accounts: ProjectAccount[]; members: string[]; userEmail: string; mutate: Mutate; onClose: () => void }
interface Target { provider: string | null; ad_account_id: string | null }
const METRICS = Object.keys(METRIC_LABELS) as MetricName[];
const LOWER_IS_BETTER = new Set<MetricName>(['spend', 'cpa', 'cpc', 'cpm']);
const CURRENCY = /^[A-Z]{3}$/;

const targetKey = ({ provider, ad_account_id }: Target) => !provider ? 'all' : ad_account_id ? accountKey(provider, ad_account_id) : provider;
function parseTarget(key: string): Target {
  if (key === 'all') return { provider: null, ad_account_id: null };
  if (!key.startsWith('[')) return { provider: key, ad_account_id: null };
  const [provider, ad_account_id] = JSON.parse(key) as [string, string];
  return { provider, ad_account_id };
}
/** The whole project, every connected platform and every account. A stored target stays selectable after its account was disabled. */
function targetOptions(accounts: ProjectAccount[], stored: Target[]): SelectOption[] {
  const providers = [...new Set(accounts.map(account => account.provider))];
  const options: SelectOption[] = [{ value: 'all', label: 'All platforms', icon: <PiStack /> },
    ...providers.map(provider => ({ value: provider, label: `All ${providerLabel(provider)} accounts`, icon: accountBrand(provider).icon, group: 'Platforms' })),
    ...accountOptions(accounts).map(option => ({ ...option, group: 'Accounts' }))];
  for (const target of stored) if (!options.some(option => option.value === targetKey(target))) {
    options.push({ value: targetKey(target), ...accountBrand(target.provider!), label: `${target.ad_account_id ?? providerLabel(target.provider!)} (not enabled)`, group: 'Not enabled' });
  }
  return options;
}
const currenciesOf = (accounts: ProjectAccount[], { provider, ad_account_id }: Target) => [...new Set(accounts
  .filter(account => (!provider || account.provider === provider) && (!ad_account_id || account.accountId === ad_account_id))
  .map(account => account.currency).filter(currency => currency !== null && CURRENCY.test(currency)))] as string[];
const positive = (value: string) => value.trim() !== '' && Number(value) > 0 && Number(value) <= 1e12;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Until somebody saved budgets or rules, the browser knows the right zone better than the stored default. */
const suggestedZone = ({ rules, time_zone }: BriefView) => rules.revision === 0 ? Intl.DateTimeFormat().resolvedOptions().timeZone : time_zone;

/** A list of form rows with stable keys. */
function useRows<T extends object>(initial: T[]) {
  const next = useRef(initial.length);
  const [rows, setRows] = useState(() => initial.map((row, key) => ({ ...row, key })));
  return {
    rows,
    add: (row: T) => setRows(current => [...current, { ...row, key: next.current++ }]),
    update: (key: number, change: Partial<T>) => setRows(current => current.map(row => row.key === key ? { ...row, ...change } : row)),
    remove: (key: number) => setRows(current => current.filter(row => row.key !== key)),
  };
}

function Row({ label, onRemove, children, className }: { label: string; onRemove: () => void; children: ReactNode; className: string }) {
  return <fieldset className={`brief-row ${className}`}><legend className="sr-only">{label}</legend>{children}
    <Button type="button" className="icon-button" aria-label={`Remove ${label}`} onClick={onRemove}><PiTrash aria-hidden="true" /></Button></fieldset>;
}
const AddRow = ({ children, disabled, onClick }: { children: ReactNode; disabled?: boolean; onClick: () => void }) =>
  <Button type="button" className="button secondary small brief-add" disabled={disabled} onClick={onClick}><PiPlus aria-hidden="true" /> {children}</Button>;

function CurrencyInput({ id, label, options, value, onChange }: { id: string; label: string; options: string[]; value: string; onChange: (value: string) => void }) {
  return <><Input id={id} aria-label={label} list={`${id}-list`} required maxLength={3} pattern="[A-Z]{3}" placeholder="EUR" autoComplete="off" spellCheck={false} value={value} onChange={event => onChange(event.target.value.toUpperCase())} />
    <datalist id={`${id}-list`}>{options.map(option => <option key={option} value={option} />)}</datalist></>;
}

export function BudgetsDialog({ brief, accounts, members, userEmail, mutate, onClose }: Props) {
  const id = useId(), { error, saving, submit } = useSubmit(mutate, onClose);
  // Kept from the moment the form opened, so a change by someone else is noticed instead of overwritten.
  const [{ rules, budgets: stored, time_zone }] = useState(brief);
  const [timeZone, setTimeZone] = useState(() => suggestedZone(brief));
  const suggest = (target: Target) => { const found = currenciesOf(accounts, target); return found.length === 1 ? found[0]! : ''; };
  const blank = (target: Target = { provider: null, ad_account_id: null }) => ({ target: targetKey(target), amount: '', currency: suggest(target) });
  const { rows, add, update, remove } = useRows(stored.length ? stored.map(budget => ({ target: targetKey(budget), amount: String(budget.amount), currency: budget.currency })) : [blank()]);
  const [block, setBlock] = useState(rules.block_over_budget);
  const initial = stored.length || rules.budget_recipients.length ? rules.budget_recipients : members.filter(email => email === userEmail);
  const [recipients, setRecipients] = useState(initial);
  const options = targetOptions(accounts, stored);
  const keys = rows.map(row => `${row.target} ${row.currency}`), duplicate = new Set(keys).size !== keys.length;
  const budgets: BriefBudget[] = rows.map(row => ({ ...parseTarget(row.target), amount: Number(row.amount), currency: row.currency }));
  const unchanged = timeZone.trim() === time_zone && block === rules.block_over_budget && same([...recipients].sort(), [...rules.budget_recipients].sort())
    && same(budgets, stored.map(({ provider, ad_account_id, amount, currency }) => ({ provider, ad_account_id, amount, currency })));
  const valid = !duplicate && isTimeZone(timeZone.trim()) && rows.every(row => positive(row.amount) && CURRENCY.test(row.currency));
  return <Dialog title="Monthly budgets" onClose={onClose} className="monitoring-dialog brief-dialog">
    <form className="form" onSubmit={event => void submit(event, { action: 'save_rules', rules: { revision: rules.revision, budgets, block_over_budget: block, budget_recipients: recipients, time_zone: timeZone.trim() } })}>
      <div className="monitoring-fields">
        {rows.map((row, index) => {
          const target = parseTarget(row.target), known = target.ad_account_id ? currenciesOf(accounts, target)[0] : undefined;
          return <Row key={row.key} className="brief-row-budget" label={`budget ${index + 1}`} onRemove={() => remove(row.key)}>
            <Field label="Applies to" htmlFor={`${id}-target-${row.key}`}><Select id={`${id}-target-${row.key}`} aria-label="Applies to" options={options} value={row.target}
              onValueChange={value => update(row.key, { target: value, currency: suggest(parseTarget(value)) || row.currency })} /></Field>
            <Field label="Per month" htmlFor={`${id}-amount-${row.key}`}><Input id={`${id}-amount-${row.key}`} type="number" inputMode="decimal" min="0" step="any" required placeholder="Amount" value={row.amount} onChange={event => update(row.key, { amount: event.target.value })} /></Field>
            <Field label="Currency" htmlFor={`${id}-currency-${row.key}`}>{known && known === row.currency
              ? <Input id={`${id}-currency-${row.key}`} readOnly value={row.currency} title="Set by the ad account" />
              : <CurrencyInput id={`${id}-currency-${row.key}`} label="Currency" options={currenciesOf(accounts, target)} value={row.currency} onChange={currency => update(row.key, { currency })} />}</Field>
          </Row>;
        })}
        {duplicate ? <Notice tone="error">Two budgets cover the same accounts in the same currency.</Notice> : null}
        <AddRow disabled={rows.length >= 50} onClick={() => add(blank())}>Add budget</AddRow>
        <p className="field-hint">Only enabled accounts in the selected currency count.</p>
        {rows.length ? <>
          <Field label="Time zone" help="This time zone sets the start and end of budget months and change freezes." htmlFor={`${id}-zone`}><TimeZoneInput id={`${id}-zone`} value={timeZone} onChange={setTimeZone} /></Field>
          <label className="brief-check"><Checkbox checked={block} onChange={event => setBlock(event.target.checked)} /><span>Block increases that would exceed the monthly budget
            <small>Applies to daily budgets changed through Adport. When off, you’ll see a warning instead.</small></span></label>
          <Recipients members={members} value={recipients} onChange={setRecipients} label="Budget alerts" empty="Off" />
        </> : null}
      </div>
      <FormActions error={error} saving={saving} disabled={!valid || unchanged} label="Save budgets" onClose={onClose} />
    </form>
  </Dialog>;
}

export function GoalsDialog({ brief, accounts, mutate, onClose }: Props) {
  const id = useId(), { error, saving, submit } = useSubmit(mutate, onClose);
  const [{ revision, goals: stored }] = useState(brief);
  const suggest = (key: string) => { const found = currenciesOf(accounts, parseTarget(key)); return found.length === 1 ? found[0]! : ''; };
  const blank = () => ({ metric: 'cpa' as MetricName, direction: 'at_most', value: '', currency: suggest('all'), target: 'all' });
  const { rows, add, update, remove } = useRows(stored.length ? stored.map(goal => ({ metric: goal.metric, direction: goal.target as string, value: String(goal.value), currency: goal.currency ?? '', target: targetKey(goal) })) : [blank()]);
  const options = targetOptions(accounts, stored);
  const goals: BriefGoal[] = rows.map(row => ({ metric: row.metric, target: row.direction as BriefGoal['target'], value: Number(row.value), currency: isMoney(row.metric) ? row.currency : null, ...parseTarget(row.target) }));
  const keys = rows.map(row => `${row.metric} ${row.direction} ${row.target}`), duplicate = new Set(keys).size !== keys.length;
  const valid = !duplicate && rows.every(row => positive(row.value) && (!isMoney(row.metric) || CURRENCY.test(row.currency)));
  const unchanged = same(goals, stored.map(({ metric, target, value, currency, provider, ad_account_id }) => ({ metric, target, value, currency, provider, ad_account_id })));
  return <Dialog title="Goals" onClose={onClose} className="monitoring-dialog brief-dialog">
    <form className="form" onSubmit={event => void submit(event, { action: 'save_brief', brief: { revision, goals } })}>
      <div className="monitoring-fields">
        {rows.map((row, index) => <Row key={row.key} className={isMoney(row.metric) ? 'brief-row-goal' : 'brief-row-goal brief-row-plain'} label={`goal ${index + 1}`} onRemove={() => remove(row.key)}>
          <Field label="Metric" htmlFor={`${id}-metric-${row.key}`}><Select id={`${id}-metric-${row.key}`} aria-label="Metric" options={METRICS.map(value => ({ value, label: METRIC_LABELS[value] }))} value={row.metric}
            onValueChange={value => update(row.key, { metric: value as MetricName, direction: LOWER_IS_BETTER.has(value as MetricName) ? 'at_most' : 'at_least' })} /></Field>
          <Field label="Applies to" htmlFor={`${id}-target-${row.key}`}><Select id={`${id}-target-${row.key}`} aria-label="Applies to" options={options} value={row.target} onValueChange={value => update(row.key, { target: value, currency: suggest(value) || row.currency })} /></Field>
          <Field label="Goal" htmlFor={`${id}-direction-${row.key}`}><Select id={`${id}-direction-${row.key}`} aria-label="Goal" options={[{ value: 'at_most', label: 'At most' }, { value: 'at_least', label: 'At least' }]} value={row.direction} onValueChange={direction => update(row.key, { direction })} /></Field>
          <Field label={row.metric === 'ctr' ? 'Value (%)' : row.metric === 'roas' ? 'Value (×)' : 'Value'} htmlFor={`${id}-value-${row.key}`}><Input id={`${id}-value-${row.key}`} type="number" inputMode="decimal" min="0" step="any" required placeholder="Value" value={row.value} onChange={event => update(row.key, { value: event.target.value })} /></Field>
          {isMoney(row.metric) ? <Field label="Currency" htmlFor={`${id}-currency-${row.key}`}><CurrencyInput id={`${id}-currency-${row.key}`} label="Currency" options={currenciesOf(accounts, parseTarget(row.target))} value={row.currency} onChange={currency => update(row.key, { currency })} /></Field> : null}
        </Row>)}
        {duplicate ? <Notice tone="error">Two goals set the same metric for the same accounts.</Notice> : null}
        <AddRow disabled={rows.length >= 20} onClick={() => add(blank())}>Add goal</AddRow>
        <p className="field-hint">Goals guide assistants without blocking changes. Totals reset each calendar month.</p>
      </div>
      <FormActions error={error} saving={saving} disabled={!valid || unchanged} label="Save goals" onClose={onClose} />
    </form>
  </Dialog>;
}

export function RulesDialog({ brief, mutate, onClose }: Props) {
  const id = useId(), { error, saving, submit } = useSubmit(mutate, onClose);
  const [{ rules, today }] = useState(brief), [time_zone] = useState(() => suggestedZone(brief));
  const [words, setWords] = useState(rules.blocked_words.join('\n')), [pattern, setPattern] = useState(rules.campaign_name_pattern ?? '');
  const { rows, add, update, remove } = useRows<BriefFreeze>(rules.freezes);
  const blocked_words = [...new Set(words.split('\n').map(word => word.trim()).filter(Boolean))];
  const freezes = rows.map(({ start, end, reason }) => ({ start, end, reason: reason.trim() }));
  const length = blocked_words.find(word => word.length < 2 || word.length > 60), reversed = freezes.some(freeze => freeze.start && freeze.end && freeze.start > freeze.end);
  const problem = length ? `“${length.length > 60 ? length.slice(0, 40) + '…' : length}” must have 2 to 60 characters.` : blocked_words.length > 100 ? 'A project can block 100 words or phrases.' : reversed ? 'The last day must not be before the first day.' : undefined;
  const valid = !problem && freezes.every(freeze => freeze.start && freeze.end && freeze.reason);
  const campaign_name_pattern = pattern.trim() || null;
  const unchanged = same({ blocked_words, campaign_name_pattern, freezes }, { blocked_words: rules.blocked_words, campaign_name_pattern: rules.campaign_name_pattern, freezes: rules.freezes.map(({ start, end, reason }) => ({ start, end, reason })) });
  return <Dialog title="Rules for ad changes" onClose={onClose} className="monitoring-dialog brief-dialog">
    <form className="form" onSubmit={event => void submit(event, { action: 'save_rules', rules: { revision: rules.revision, blocked_words, campaign_name_pattern, freezes, ...(rules.revision === 0 ? { time_zone } : {}) } })}>
      <div className="monitoring-fields">
        <Field label="Blocked words" help="Adport checks headlines, descriptions and other ad text for whole words, ignoring upper and lower case. It cannot read text inside images and videos, or in posts that already exist." htmlFor={`${id}-words`}>
          <Textarea className="brief-area" id={`${id}-words`} rows={4} placeholder={'One word or phrase per line, e.g.\nguaranteed\nbest price'} value={words} onChange={event => setWords(event.target.value)} /></Field>
        <Field label="Campaign names" help="Every new or renamed campaign must match. * stands for any text. Everything else must match exactly, including upper and lower case." htmlFor={`${id}-pattern`}>
          <Input id={`${id}-pattern`} maxLength={120} placeholder="Example: DE_*_Search" autoComplete="off" spellCheck={false} value={pattern} onChange={event => setPattern(event.target.value)} /></Field>
        <div className="field"><div className="field-label"><span>Change freezes</span></div>
          {rows.map((row, index) => <Row key={row.key} className="brief-row-freeze" label={`dates ${index + 1}`} onRemove={() => remove(row.key)}>
            <Field label="First day" htmlFor={`${id}-start-${row.key}`}><Input id={`${id}-start-${row.key}`} type="date" required value={row.start} onChange={event => update(row.key, { start: event.target.value, ...(row.end < event.target.value ? { end: event.target.value } : {}) })} /></Field>
            <Field label="Last day" htmlFor={`${id}-end-${row.key}`}><Input id={`${id}-end-${row.key}`} type="date" required min={row.start} value={row.end} onChange={event => update(row.key, { end: event.target.value })} /></Field>
            <Field label="Reason" htmlFor={`${id}-reason-${row.key}`}><Input id={`${id}-reason-${row.key}`} required maxLength={200} placeholder="e.g. Christmas sale" value={row.reason} onChange={event => update(row.key, { reason: event.target.value })} /></Field>
          </Row>)}
          <AddRow disabled={rows.length >= 20} onClick={() => add({ start: today, end: today, reason: '' })}>Add dates</AddRow>
          <p className="field-hint">You can still pause ads or lower budgets. Dates follow {time_zone}, set in Monthly budgets.</p>
        </div>
        {problem ? <Notice tone="error">{problem}</Notice> : null}
      </div>
      <FormActions error={error} saving={saving} disabled={!valid || unchanged} label="Save rules" onClose={onClose} />
    </form>
  </Dialog>;
}

export function BriefDialog({ brief, mutate, onClose }: Props) {
  const id = useId(), { error, saving, submit } = useSubmit(mutate, onClose);
  const [stored] = useState(brief);
  const initialGoal = stored.objective?.success || (stored.objective ? outcomes[stored.objective.outcome] : '');
  const [about, setAbout] = useState(stored.about ?? ''), [guidance, setGuidance] = useState(stored.guidance ?? '');
  const [goal, setGoal] = useState(initialGoal);
  const patch = {
    ...(about.trim() !== (stored.about ?? '') && { about: about.trim() }),
    ...(guidance.trim() !== (stored.guidance ?? '') && { guidance: guidance.trim() }),
    ...(goal.trim() !== initialGoal && { objective: goal.trim() ? {
      outcome: 'custom', success: goal.trim(), source: stored.objective?.source,
    } : null }),
  };
  return <Dialog title="Edit brief" onClose={onClose} className="monitoring-dialog brief-dialog">
    <form className="form" onSubmit={event => void submit(event, { action: 'save_brief', brief: { revision: stored.revision, ...patch } })}>
      <div className="monitoring-fields">
        <Field label="About your business" htmlFor={id + '-about'}><Textarea className="brief-area" id={id + '-about'} rows={4} maxLength={4000} placeholder="What do you sell and who are your customers?" value={about} onChange={event => setAbout(event.target.value)} /></Field>
        <Field label="Goals" htmlFor={id + '-goal'}><Textarea className="brief-area" id={id + '-goal'} rows={3} maxLength={500} placeholder="What would success look like? How do you measure it?" value={goal} onChange={event => setGoal(event.target.value)} /></Field>
        <Field label="Instructions" htmlFor={id + '-guidance'}><Textarea className="brief-area" id={id + '-guidance'} rows={3} maxLength={4000} placeholder="Reporting preferences, tone or campaigns to leave alone" value={guidance} onChange={event => setGuidance(event.target.value)} /></Field>
        <p className="field-hint">Shared with project members and connected assistants. Leave out passwords and customer data.</p>
      </div>
      <FormActions error={error} saving={saving} disabled={!Object.keys(patch).length} label="Save brief" onClose={onClose} />
    </form>
  </Dialog>;
}
