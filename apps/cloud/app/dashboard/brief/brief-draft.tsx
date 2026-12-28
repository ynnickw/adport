'use client';

import { useEffect, useRef, useState } from 'react';
import type { BriefObjective, BriefView } from '@adport/core';
import { Button, Disclosure, Input, Textarea } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/feedback';
import { Select } from '@/components/ui/select';
import { Field } from '@/components/ui/ui';
import type { generateBrief } from '@/lib/brief/generate';

type Draft = Awaited<ReturnType<typeof generateBrief>>;
export const outcomes: Record<BriefObjective['outcome'], string> = {
  paying_customers: 'New paying customers', qualified_leads: 'Qualified leads', profitable_revenue: 'Profitable revenue',
  market_validation: 'Market validation', acquisition_payback: 'Acquisition payback', custom: 'Other outcome',
};

export function firstQuestion(brief: BriefView) {
  const next = brief.in_scope?.find(item => item.review_on);
  if (next) return 'What should we check for the review on ' + next.review_on + '?';
  const outcome = brief.objective?.outcome;
  if (outcome === 'paying_customers') return 'Which campaigns brought in new paying customers in the last 7 complete days?';
  if (outcome === 'qualified_leads') return 'Which campaigns generated qualified leads in the last 7 complete days?';
  const target = outcome && outcome !== 'custom' ? outcomes[outcome].toLowerCase() : 'the goals in our brief';
  return 'How did campaigns perform against ' + target + ' in the last 7 complete days?';
}

export async function requestBrief<T>(projectId: string, body: object) {
  const response = await fetch('/api/dashboard/brief?' + new URLSearchParams({ projectId }), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok) throw Error(value.error || 'Could not load the brief. Try again.');
  return value as T;
}

const plain = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return 'None';
  if (Array.isArray(value)) return value.length ? value.map(plain).join('\n') : 'None';
  if (typeof value === 'object') return Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).filter(([, item]) => item != null && item !== '')
    .map(([key, item]) => key === 'outcome' ? outcomes[item as BriefObjective['outcome']] : key.replaceAll('_', ' ') + ' · ' + plain(item)).join(' · ');
  return value === 'None' ? '“None”' : String(value);
};
function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(comparable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, comparable(item)]));
  return value === '' ? null : value ?? null;
}
export function changes(before: object, after: object) {
  return Object.entries(after).filter(([key, value]) => key !== 'revision' && JSON.stringify(comparable(value)) !== JSON.stringify(comparable(Reflect.get(before, key))))
    .map(([key, value]) => ({ label: key.replaceAll('_', ' '), before: plain(Reflect.get(before, key)), after: plain(value) }));
}

export function Diff({ rows }: { rows: ReturnType<typeof changes> }) {
  if (!rows.length) return <p className="field-hint">No changes to save.</p>;
  return <dl className="brief-diff">{rows.map(row => <div key={row.label}><dt>{row.label}</dt>
    <dd><span>Current</span>{row.before}</dd><dd><span>Proposed</span>{row.after}</dd></div>)}</dl>;
}

export const draftKey = (project: string, user: string) => 'brief-draft:' + project + ':' + user;
export function useDraft(project: string, user: string) {
  const key = draftKey(project, user);
  const [draft, setDraft] = useState<Draft>();
  useEffect(() => {
    try { setDraft(JSON.parse(sessionStorage.getItem(key) || 'null') ?? undefined); } catch { /* Private browsing. */ }
  }, [key]);
  const remember = (value?: Draft) => {
    setDraft(value);
    try { if (value) sessionStorage.setItem(key, JSON.stringify(value)); else sessionStorage.removeItem(key); } catch { /* In-memory only. */ }
  };
  return { draft, remember };
}

export function DraftDialog({ brief, projectId, manual, draft, remember, onClose, onSave, onAgent }: {
  brief: BriefView; projectId: string; manual?: boolean; onClose: () => void; onSave: () => void; onAgent?: () => void;
} & ReturnType<typeof useDraft>) {
  const [base] = useState(brief);
  const initial: Draft = { revision: base.revision, about: base.about ?? '', guidance: base.guidance ?? '', priorities: base.priorities ?? [],
    objective: base.objective ?? null, sources: [], gaps: [] };
  const [step, setStep] = useState<'start' | 'edit' | 'review'>(manual || draft ? 'edit' : 'start');
  const [website, setWebsite] = useState(''), [material, setMaterial] = useState('');
  const [value, setValue] = useState(manual ? initial : draft ?? initial);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (panel.current) panel.current.scrollTop = 0; }, [step]);
  const update = (next: Partial<Draft>) => {
    const data = { ...value, ...next };
    setValue(data);
    if (!manual) remember(data);
  };
  const { objective, about, guidance } = value;
  const priorities = value.priorities.map(item => item.trim()).filter(Boolean);
  const proposal = { objective, about: about.trim(), guidance: guidance.trim(), priorities };
  const questions = [!objective && 'What outcome matters most?', !about.trim() && 'Who are you trying to reach?',
    !priorities.length && 'What should the team focus on first?', objective && !objective.source?.trim() && 'Where do you measure success?'].filter(Boolean);
  const diff = changes(initial, proposal);
  const stale = value.revision !== brief.revision;
  const problem = stale ? 'The brief has changed. Discard this draft and start from the latest version.'
    : priorities.length > 8 || priorities.some(item => item.length > 240) ? 'Use up to eight priorities, each under 241 characters.'
      : objective?.outcome === 'custom' && !objective.success?.trim() ? 'Describe what success means.' : null;
  async function advance() {
    if (busy || (step !== 'start' && (problem || !diff.length))) return;
    setError(undefined); setBusy(true);
    try {
      if (step === 'start') {
        const result = await requestBrief<{ draft: Draft }>(projectId, { action: 'generate', input: { website, material } });
        update(result.draft); setStep('edit');
      } else if (step === 'edit') setStep('review');
      else {
        await requestBrief(projectId, { action: 'save_brief', brief: { revision: value.revision, ...proposal } });
        if (!manual) remember();
        onSave(); onClose();
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Refresh and check the brief before retrying.'); }
    finally { setBusy(false); }
  }
  return <Dialog className="monitoring-dialog brief-dialog" title={step === 'review' ? 'Review changes' : manual ? 'Objective and priorities' : step === 'edit' ? 'Edit your draft' : 'Generate my brief'} onClose={() => !busy && onClose()}>
    <form className="form" onSubmit={event => { event.preventDefault(); void advance(); }}>
      <div className="monitoring-fields brief-flow" ref={panel}>
        {step === 'start' ? <>
          <p>Start with enabled accounts, campaign names, ads and the last 28 complete days of results. You’ll review the draft before anything is saved.</p>
          <Field label="Website (optional)" htmlFor="brief-site"><Input id="brief-site" type="url" placeholder="https://example.com" maxLength={1000} value={website} onChange={event => setWebsite(event.target.value)} /></Field>
          <Field label="Client material (optional)" htmlFor="brief-client"><Textarea id="brief-client" rows={4} maxLength={12000} placeholder="Paste a short client brief or product description" value={material} onChange={event => setMaterial(event.target.value)} /></Field>
          <Input type="file" accept=".md,.txt,text/plain,text/markdown" aria-label="Use a text file" onChange={async event => {
            const file = event.target.files?.[0]; if (!file) return;
            if (file.size > 48000) return setError('Use a short text excerpt instead.');
            try { setMaterial((await file.text()).slice(0, 12000)); setError(undefined); } catch { setError('Paste the text instead.'); }
          }} />
          <p className="field-hint">Leave out secrets and customer data. Drafts stay in this tab until discarded or saved. Saved text is shared with project members and assistants.</p>
          {onAgent ? <Button type="button" className="link-button" onClick={onAgent}>Use a connected assistant with documents</Button> : null}
        </> : <>
          {value.sources.length || value.gaps.length ? <Disclosure label={'Observed evidence · ' + value.sources.length + ' items'} className="brief-evidence">
            {value.sources.map((source, i) => <p key={i}><strong>{source.label}</strong><br />{source.observation}</p>)}
            {value.gaps.length ? <strong>Unknowns and missing evidence</strong> : null}
            {value.gaps.map((gap, i) => <p key={i}>{gap}</p>)}
          </Disclosure> : null}
          {value.gaps.length ? <p className="field-hint">Some sources were unavailable. Open the evidence above for details.</p> : null}
          {step === 'review' ? <>
            <Diff rows={diff} />
            <p>Only these brief fields will change. Budgets, rules and permissions have their own approvals. No campaigns will change.</p>
          </> : <>
            {!manual ? <p>These are suggestions. Keep what fits, edit the rest, and leave unknowns blank. Platform conversions may include repeat customers.</p> : null}
            {!manual && questions.length ? <p className="field-hint"><strong>Still open</strong> · {questions.join(' ')}</p> : null}
            <Field label="Business objective" htmlFor="brief-outcome"><Select id="brief-outcome" aria-label="Business objective" value={objective?.outcome ?? ''}
              options={[{ value: '', label: 'Decide later' }, ...Object.entries(outcomes).map(([value, label]) => ({ value, label }))]}
              onValueChange={outcome => update({ objective: outcome ? { ...objective, outcome: outcome as BriefObjective['outcome'] } : null })} /></Field>
            {objective ? <>
              <Field label="What counts as success?" htmlFor="brief-success"><Input id="brief-success" maxLength={500} value={objective.success ?? ''} placeholder="A first purchase by a new customer" onChange={event => update({ objective: { ...objective, success: event.target.value } })} /></Field>
              <Field label="Measurement source (optional)" htmlFor="brief-source"><Input id="brief-source" maxLength={160} placeholder="Stripe, PostHog or your CRM" value={objective.source ?? ''} onChange={event => update({ objective: { ...objective, source: event.target.value } })} /></Field>
              <p className="field-hint">Naming a source doesn’t connect or verify it. Numeric targets are optional.</p>
            </> : null}
            <Field label="Current priorities · one per line" htmlFor="brief-priorities"><Textarea id="brief-priorities" rows={3} value={value.priorities.join('\n')} onChange={event => update({ priorities: event.target.value.split('\n') })} /></Field>
            {!manual ? <>
              <Field label="About the business" htmlFor="brief-about"><Textarea id="brief-about" rows={3} maxLength={4000} value={about} onChange={event => update({ about: event.target.value })} /></Field>
              <Field label="Working preferences" htmlFor="brief-guidance"><Textarea id="brief-guidance" rows={2} maxLength={4000} value={guidance} onChange={event => update({ guidance: event.target.value })} /></Field>
              <Button type="button" className="link-button" disabled={busy} onClick={() => { remember(); setValue(initial); setStep('start'); }}>Discard draft</Button>
            </> : null}
          </>}
        </>}
      </div>
      <footer>{error || problem ? <Notice tone="error">{error || problem}</Notice> : null}
        <div className="modal-actions"><Button type="button" className="button secondary" disabled={busy} onClick={() => step === 'review' ? setStep('edit') : onClose()}>{step === 'review' ? 'Edit' : manual ? 'Cancel' : step === 'edit' ? 'Resume later' : 'Skip'}</Button>
          <Button type="submit" className="button" disabled={step !== 'start' && (!diff.length || Boolean(problem))} pending={busy} pendingLabel={step === 'start' ? 'Reading…' : 'Saving…'}>
            {step === 'start' ? 'Create draft' : step === 'edit' ? 'Review changes' : 'Save brief'}</Button></div>
      </footer>
    </form>
  </Dialog>;
}
