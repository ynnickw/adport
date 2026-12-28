'use client';

import { useId, useState, type FormEvent } from 'react';
import type { BriefNoteAddInput, BriefNoteView, BriefView } from '@adport/core';
import { Button, Disclosure, Input, Textarea } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/feedback';
import { Select } from '@/components/ui/select';
import { Field } from '@/components/ui/ui';
import { accountKey, accountOptions, FormActions, useSubmit, type Mutate, type ProjectAccount } from '@/components/dashboard/project-form';
import { providerLabel } from '@/lib/connections/providers';
import { longDate } from '@/lib/brief/options';
import { dateAndTime } from '@/lib/monitoring/timing';
import type { Suggestion, Workspace } from '@/lib/brief/workspace';
import { changes, Diff } from './brief-draft';

export const kinds = { note: 'Note', decision: 'Decision', experiment: 'Experiment', learning: 'Learning', reminder: 'Reminder', restriction: 'Restriction' };
export function NoteForm({ brief, accounts, mutate, onSave, initial, suggestion }: {
  brief: BriefView; accounts: ProjectAccount[]; mutate: Mutate; onSave: () => void; initial?: Suggestion; suggestion?: boolean;
}) {
  const prefix = useId();
  const [note, setNote] = useState<BriefNoteAddInput>(initial?.note ?? { date: brief.today, text: '' });
  const [revision] = useState(brief.notes_revision);
  const [saving, setSaving] = useState(false), [error, setError] = useState<string>();
  const patch = (next: Partial<BriefNoteAddInput>) => setNote({ ...note, ...next });
  const account = note.provider && note.ad_account_id ? accountKey(note.provider, note.ad_account_id) : note.provider ?? '';
  const platforms = [...new Set([...accounts.map(item => item.provider), ...(note.provider ? [note.provider] : [])])];
  const needsResult = initial?.source.startsWith('experiment:') && note.text.trim() === initial.note.text.trim();
  const related = brief.in_scope?.filter(other => (!other.provider || other.provider === note.provider)
    && (!other.ad_account_id || other.ad_account_id === note.ad_account_id)
    && (other.entity ? other.entity === note.entity?.trim() : other.kind === 'restriction'));
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || needsResult) return;
    setSaving(true);
    const failure = await mutate({ action: 'add_note', note: { ...note, text: note.text.trim() }, ...(initial ? { source: initial.source, notes_revision: revision } : {}) });
    setSaving(false);
    if (failure) setError(failure); else onSave();
  }
  return <form className="brief-note-form" onSubmit={event => void save(event)}>
    {error ? <Notice tone="error">{error}</Notice> : null}
    <div><Select aria-label="Note type" options={Object.entries(kinds).map(([value, label]) => ({ value, label }))} value={note.kind ?? 'note'}
      onValueChange={kind => patch({ kind: kind as BriefNoteAddInput['kind'] })} />
      <Input type="date" aria-label="Date of the note" required value={note.date ?? brief.today} onChange={event => patch({ date: event.target.value })} /></div>
    {note.kind === 'restriction' ? <p className="field-hint">Advisory only. To block a change, use Rules for ad changes.</p> : null}
    <Textarea aria-label="New note" rows={2} maxLength={1000} required placeholder="What did you decide or learn?" value={note.text} onChange={event => patch({ text: event.target.value })} />
    {needsResult ? <p className="field-hint">Add the outcome of the experiment before saving this learning.</p> : null}
    <Disclosure label="Evidence, campaign and follow-up" open={suggestion || undefined}>
      <fieldset className="brief-note-fields">
        <Field label="Rationale" htmlFor={prefix + "rationale"}><Textarea id={prefix + "rationale"} aria-label="Rationale" rows={2} maxLength={500} value={note.rationale ?? ''} onChange={event => patch({ rationale: event.target.value })} /></Field>
        <Field label="Evidence" htmlFor={prefix + "evidence"}><Textarea id={prefix + "evidence"} aria-label="Evidence" rows={2} maxLength={500} value={note.evidence ?? ''} onChange={event => patch({ evidence: event.target.value })} /></Field>
        <Field label="Account" htmlFor={prefix + "account"}><Select id={prefix + "account"} aria-label="Note account" value={account} options={[{ label: 'Whole project', value: '' }, ...platforms.map(value => ({ value, label: 'All ' + providerLabel(value) + ' accounts' })), ...accountOptions(accounts)]}
          onValueChange={value => { const [provider, ad_account_id] = value.startsWith('[') ? JSON.parse(value) : [value || null, null]; patch({ provider, ad_account_id }); }} /></Field>
        <Field label="Campaign or entity" htmlFor={prefix + "campaign"}><Input id={prefix + "campaign"} aria-label="Campaign or entity" maxLength={200} value={note.entity ?? ''} onChange={event => patch({ entity: event.target.value || undefined })} /></Field>
        <Field label="Review on" htmlFor={prefix + "review"}><Input id={prefix + "review"} type="date" aria-label="Review on" value={note.review_on ?? ''} onChange={event => patch({ review_on: event.target.value || undefined })} /></Field>
        {!account ? <p className="field-hint">Project-wide notes are visible to every assistant. Choose an account for platform-specific information.</p> : null}
      </fieldset>
    </Disclosure>
    {related?.length ? <Notice>Check for conflicting guidance before saving. {related.map(item => item.text).join(' · ')}</Notice> : null}
    <div><Button type="submit" className="button small" pending={saving} pendingLabel="Adding…" disabled={Boolean(needsResult) || !note.text.trim() || !note.date && !initial}>{initial ? 'Save suggestion' : 'Add note'}</Button></div>
  </form>;
}

export function NoteStatus({ note, mutate }: { note: BriefNoteView; mutate: Mutate }) {
  const [state, setState] = useState(note.state ?? 'active'), [date, setDate] = useState(note.review_on ?? '');
  const [error, setError] = useState<string>(), [pending, setPending] = useState(false);
  const [version] = useState(note.version);
  return <Disclosure className="brief-note-status" label="Review note">
    <div className="brief-inline">
      <Select aria-label="Note status" value={state} options={['active', 'resolved', 'superseded'].map(value => ({ value, label: value[0]!.toUpperCase() + value.slice(1) }))}
        onValueChange={next => setState(next as typeof state)} />
      <Input aria-label="Next review" type="date" value={date} onChange={event => setDate(event.target.value)} />
      <Button type="button" className="button small secondary" pending={pending} pendingLabel="Saving…" disabled={state === note.state && date === (note.review_on ?? '')}
        onClick={async () => { setPending(true); setError(await mutate({ action: 'update_note', note_id: note.id, version, state, review_on: date || null })); setPending(false); }}>Save status</Button>
    </div>{error ? <Notice tone="error">{error}</Notice> : null}
  </Disclosure>;
}

export function Suggestions({ items, brief, accounts, mutate }: { items: Suggestion[]; brief: BriefView; accounts: ProjectAccount[]; mutate: Mutate }) {
  const [selection, setSelection] = useState<Suggestion>();
  const [error, setError] = useState<string>(), [pending, setPending] = useState<string>();
  return <div className="brief-block">
    <strong>Worth saving?</strong>
    {items.map(item => <div className="brief-item" key={item.source}>
      <div>{item.note.text}<div className="cell-sub">{item.note.evidence}{item.note.review_on ? ' · Review ' + longDate(item.note.review_on) : ''}</div></div>
      <div className="brief-inline"><Button className="button small secondary" onClick={() => setSelection(item)}>Review suggestion</Button>
        <Button className="link-button" pending={pending === item.source} disabled={!!pending} onClick={async () => {
          setPending(item.source); setError(await mutate({ action: 'dismiss', source: item.source })); setPending(undefined);
        }}>Dismiss</Button></div>
    </div>)}
    {error ? <Notice tone="error">{error}</Notice> : null}
    {selection ? <Dialog title="Review suggestion" onClose={() => setSelection(undefined)}>
      <NoteForm suggestion initial={selection} accounts={accounts} brief={brief} mutate={mutate} onSave={() => setSelection(undefined)} />
    </Dialog> : null}
  </div>;
}

type Version = Workspace['history'][number];
function restoration(brief: BriefView, item: Version) {
  if (item.section === 'rules') {
    const { revision, active_freeze: _freeze, ...rules } = brief.rules;
    const current = { ...rules, time_zone: brief.time_zone, budgets: brief.budgets.map(({ amount, currency, provider, ad_account_id }) => ({ amount, currency, provider, ad_account_id })) };
    return { rows: changes(current, item.snapshot), body: { action: 'save_rules', rules: { ...item.snapshot, revision } } };
  }
  if (item.section === 'brief') return { rows: changes(brief, item.snapshot), body: { action: 'save_brief', brief: { ...item.snapshot, revision: brief.revision } } };
  const { id, author: _author, version: _version, state, review_on, ...fields } = item.snapshot;
  const existing = brief.notes.find(note => note.id === id);
  if (existing) return { rows: changes(existing, { state, review_on }), body: { action: 'update_note', note_id: id, version: existing.version, state, review_on } };
  const note = Object.fromEntries(Object.entries({ ...fields, review_on }).filter(([, value]) => value !== null));
  return { rows: changes({}, note), body: { action: 'add_note', notes_revision: brief.notes_revision, note } };
}

export function History({ brief, history, mutate, canEdit, canEditRules }: {
  brief: BriefView; history: Version[]; mutate: Mutate; canEdit: boolean; canEditRules: boolean;
}) {
  const [selected, setSelected] = useState<{ version: Version; base: BriefView }>();
  const close = () => setSelected(undefined);
  const { error, saving, submit } = useSubmit(mutate, close);
  const restore = selected && restoration(selected.base, selected.version);
  const allowed = selected?.version.section === 'rules' ? canEditRules : canEdit;
  return <Disclosure className="brief-expand" label={'Revision history · ' + history.length}>
    {history.length ? history.map(item => <div className="brief-item" key={item.section + item.revision}>
      <div><strong>{item.section === 'brief' ? 'Brief' : item.section === 'rules' ? 'Budgets and rules' : 'Note'} · v{item.revision}</strong>
        <div className="cell-sub">Changed {dateAndTime(item.changedAt, brief.time_zone)} · {item.author ?? 'Project connection'}</div></div>
      <Button type="button" className="button secondary small" onClick={() => setSelected({ version: item, base: brief })}>Compare</Button>
    </div>) : <p>No earlier edits yet.</p>}
    {selected && restore ? <Dialog title="Compare revision" className="monitoring-dialog" onClose={close}>
      <form className="form" onSubmit={event => void submit(event, restore.body)}>
        <div className="monitoring-fields brief-flow">
          <p>{selected.version.section === 'note' ? selected.version.snapshot.text : 'Restoring saves a new revision. Assistant permissions stay unchanged.'}</p>
          {restore.body.action === 'add_note' ? <p>This will add a new active copy of a deleted note.</p> : null}
          <Diff rows={restore.rows} />
        </div>
        {allowed ? <FormActions error={error} saving={saving} disabled={!restore.rows.length} label={selected.version.section === 'rules' ? 'Approve and restore rules' : 'Restore revision'} onClose={close} /> : <footer>Read only</footer>}
      </form>
    </Dialog> : null}
  </Disclosure>;
}
