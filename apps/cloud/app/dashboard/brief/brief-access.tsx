'use client';

import { useState } from 'react';
import type { BriefView } from '@adport/core';
import { accountKey, accountOptions, FormActions, useSubmit, type Mutate, type ProjectAccount } from '@/components/dashboard/project-form';
import { Button, Disclosure, Input } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/feedback';
import { NumberStepper } from '@/components/ui/number-stepper';
import { Select } from '@/components/ui/select';
import { Field } from '@/components/ui/ui';
import { providerLabel } from '@/lib/connections/providers';
import { dateAndTime } from '@/lib/monitoring/timing';
import type { Workspace } from '@/lib/brief/workspace';
import { requestBrief } from './brief-draft';

type Reader = Workspace['readers'][number];
export const readLabel = (reader: Reader | undefined, zone: string) => reader?.last
  ? reader.name + ' · v' + reader.last.revision + ' · ' + dateAndTime(reader.last.at, zone) + (reader.last.changed ? ' · Changed since read' : ' · Up to date')
  : 'No verified brief read yet';

const modes = { standard: 'Use project approvals', read: 'Read and recommend', preview: 'Preview only', pause: 'Delegate a campaign pause' };
function AuthorityDialog({ workspace, accounts, mutate, onClose }: {
  workspace: Workspace; accounts: ProjectAccount[]; mutate: Mutate; onClose: () => void;
}) {
  const { error, saving, submit } = useSubmit(mutate, onClose);
  const [base] = useState(workspace.access);
  const [mode, setMode] = useState(base?.mode ?? 'standard');
  const [target, setTarget] = useState(base?.provider ? accountKey(base.provider, base.accountId!) : '');
  const [campaign, setCampaign] = useState(base?.campaignId ?? ''), [limit, setLimit] = useState(String(base?.attemptLimit ?? 1));
  const [date, setDate] = useState(''), [review, setReview] = useState(false);
  const eligible = accounts.filter(item => workspace.supported.some(target => target.provider === item.provider && target.accountId === item.accountId));
  const account = eligible.find(item => target === accountKey(item.provider, item.accountId));
  const expiry = date ? new Date(date) : null;
  const pause = mode === 'pause';
  const disabled = pause ? !account || !campaign.trim() || !expiry || expiry.getTime() <= Date.now() || expiry.getTime() > Date.now() + 30 * 86400000
    || !Number.isInteger(Number(limit)) || Number(limit) < 1 || Number(limit) > 10 || workspace.dashboardRequired : mode === (base?.mode ?? 'standard');
  const authority = { revision: base?.revision ?? 0, mode, ...(pause && expiry ? { accountId: account?.accountId, provider: account?.provider,
    campaignId: campaign.trim(), attemptLimit: Number(limit), expiresAt: expiry.toISOString() } : {}) };
  return <Dialog title={review ? 'Confirm assistant access' : 'Assistant access'} className="monitoring-dialog" onClose={onClose}>
    <form className="form" onSubmit={event => {
      if (!review) { event.preventDefault(); setReview(true); }
      else void submit(event, { action: 'authority', authority });
    }}>
      <div className="monitoring-fields brief-flow">
        <p>Applies to all current and future write-enabled assistants and API keys on this project. Read-only connections stay read-only. Project policies can still block changes.</p>
        {review ? <strong>{modes[mode]}</strong> : <Field label="Ad changes" htmlFor="authority-mode">
          <Select aria-label="Ad changes" id="authority-mode" value={mode} onValueChange={next => setMode(next as typeof mode)}
            options={Object.entries(modes).map(([value, label]) => ({ value, label, disabled: value === 'pause' && (!eligible.length || workspace.dashboardRequired) }))} /></Field>}
        {mode === 'standard' ? <Notice>Resumes the ordinary project policy. With in-chat approvals enabled, assistants can apply after confirmation.</Notice>
          : mode === 'preview' ? <p>All ad changes need a signed-in dashboard approval. This revokes any delegated pause.</p>
            : mode === 'read' ? <p>Assistants cannot prepare or apply ad changes. Existing dashboard approvals remain available.</p>
              : <>
                <p>Only a single campaign pause can be delegated. Other ad changes, including bulk actions, need dashboard approval. Revoking or expiring a grant leaves previews available.</p>
                {review ? <Notice>Pause campaign {campaign} on {account?.name} ({account?.provider} · {account?.accountId}). Up to {limit} {Number(limit) === 1 ? 'attempt' : 'attempts'} across all assistants in any 24 hours, until {expiry?.toUTCString()}.</Notice> : <>
                  <Field label="Account" htmlFor="authority-target"><Select id="authority-target" aria-label="Account" value={target} onValueChange={next => { setTarget(next); setCampaign(''); }}
                    options={[{ value: '', label: 'Select an enabled account' }, ...accountOptions(eligible)]} /></Field>
                  <Field label="Exact campaign ID" htmlFor="authority-campaign"><Input id="authority-campaign" maxLength={200} value={campaign} onChange={event => setCampaign(event.target.value)} /></Field>
                  <Field label="Shared attempts per rolling 24 hours (1–10)" htmlFor="authority-limit"><NumberStepper id="authority-limit" label="Shared attempts" min={1} integer step={() => 1} value={limit} onValueChange={setLimit} /></Field>
                  <Field label="Expires within 30 days · your local time" htmlFor="authority-expiry"><Input id="authority-expiry" type="datetime-local" value={date} onChange={event => setDate(event.target.value)} /></Field>
                  <p className="field-hint">Attempts count even if a provider times out. Replacing a grant keeps the same rolling count.</p>
                </>}
              </>}
        {workspace.dashboardRequired ? <p>Project policy requires dashboard approval.</p> : !eligible.length ? <p>No enabled, writable accounts support the shared campaign pause tool.</p> : null}
      </div>
      <FormActions label={review ? 'Confirm access' : 'Review access'} saving={saving} error={error} disabled={disabled} onClose={review ? () => setReview(false) : onClose} />
    </form>
  </Dialog>;
}

export function BriefAccess({ workspace, brief, projectId, canEdit, accounts, mutate }: {
  workspace: Workspace; brief: BriefView; projectId: string; canEdit: boolean; accounts: ProjectAccount[]; mutate: Mutate;
}) {
  const [editing, setEditing] = useState(false), [busy, setBusy] = useState<string>(), [error, setError] = useState<string>();
  const [preview, setPreview] = useState<BriefView>();
  const { access, readers, dashboardRequired } = workspace;
  const canManage = canEdit && workspace.owner;
  const mode = access?.mode ?? 'standard';
  const read = async (key: string) => {
    setBusy(key); setError(undefined);
    try { setPreview((await requestBrief<{ brief: BriefView }>(projectId, { action: 'preview', connection: key })).brief); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not load the preview.'); }
    finally { setBusy(undefined); }
  };
  return <Disclosure className="brief-expand" label="Assistant access and reads" id="assistant-reads">
    <div className="brief-item"><div><strong>{mode === 'pause' ? 'Campaign pause' : modes[mode]}</strong>
      <div className="cell-sub">{mode === 'pause' && access ? [access.provider, access.accountId, 'Campaign ' + access.campaignId,
        access.used + ' of ' + access.attemptLimit + ' shared attempts in 24h', (access.expired ? 'Expired ' : 'Until ') + dateAndTime(access.expiresAt!, brief.time_zone)].join(' · ')
        : 'No delegated actions.'} {dashboardRequired || access?.expired ? 'Dashboard approval required for ad changes.' : ''}</div></div>
      {canManage ? <div className="brief-inline"><Button type="button" className="button small secondary" onClick={() => setEditing(true)}>Manage access</Button>
        {mode === 'pause' ? <Button type="button" className="link-button" disabled={!!busy} onClick={async () => {
          setBusy('revoke'); setError(await mutate({ action: 'authority', authority: { revision: access!.revision, mode: 'preview' } })); setBusy(undefined);
        }}>Revoke pause</Button> : null}</div> : null}
    </div>
    <p className="field-hint">A successful read shows what Adport returned. It can’t verify whether an assistant followed the advice. Preview uses the current connection and the last read’s platform filter.</p>
    {readers.length ? readers.map(reader => <div className="brief-item" key={reader.key}>
      <div><strong>{reader.name}</strong><div className="cell-sub">{reader.providers ? reader.providers.map(providerLabel).join(', ') || 'No platforms' : 'All platforms'} · {reader.write ? 'Write-enabled' : 'Read only'}</div>
        <div>{reader.last ? readLabel(reader, brief.time_zone) + ' · Rules v' + reader.last.rules + ' · Notes v' + reader.last.notes : 'No verified brief read yet'}</div>
        {reader.last?.items.map(note => <div className="cell-sub" key={note.id}>{note.kind} · {note.text}{note.state !== 'active' ? ' (now ' + note.state + ')' : ''}</div>)}</div>
      <Button className="button small secondary" pending={busy === reader.key} pendingLabel="Loading…" disabled={!!busy} onClick={() => void read(reader.key)}>Preview what your assistant sees</Button>
    </div>) : <p>No active assistant connections visible to you. <a href="/dashboard/agents">Connect an assistant</a></p>}
    {error ? <Notice tone="error">{error}</Notice> : null}
    {preview ? <Dialog title="What your assistant sees" className="monitoring-dialog" onClose={() => setPreview(undefined)}>
      <div className="monitoring-fields brief-flow"><p>Current brief_get response · Preview only</p><pre>{JSON.stringify(preview, null, 2)}</pre></div>
    </Dialog> : null}
    {editing ? <AuthorityDialog {...{ workspace, accounts, mutate }} onClose={() => setEditing(false)} /> : null}
  </Disclosure>;
}
