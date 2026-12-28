'use client';

import { Button, Input } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/dialog';
import { useState } from 'react';

export function DangerZone({ organizationId, isDefaultProject = true }: { organizationId: string; isDefaultProject?: boolean }) {
  const subject = isDefaultProject ? 'organization' : 'project';
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string>();
  const [loginKept, setLoginKept] = useState(false);
  const [busy, setBusy] = useState(false);
  function close() {
    if (busy) return;
    if (loginKept) {
      window.location.assign('/');
      return;
    }
    setOpen(false);
    setConfirmation('');
    setError(undefined);
  }

  async function deleteOrganization() {
    if (confirmation !== 'DELETE' || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch('/api/deletion', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ organization_id: organizationId, confirmation }),
      });
      const result = await response.json().catch(() => ({})) as { error?: string; login_deletion_failed?: boolean };
      if (!response.ok) throw new Error(result.error ?? `Unable to delete this ${subject}.`);
      if (result.login_deletion_failed) {
        setLoginKept(true);
        setBusy(false);
        return;
      }
      window.location.assign('/');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : `Unable to delete this ${subject}.`);
      setBusy(false);
    }
  }

  return (
    <div className="settings-row project-settings-row">
      <div className="settings-row-copy">
        <h3>Delete {subject}</h3>
        <p className="settings-note">Permanently delete this {subject} and its Adport data.</p>
      </div>
      <Button type="button" className="button danger small" onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        setOpen(true);
      }}>Delete {subject}</Button>
      {open && loginKept ? <Dialog title="Organization deleted" onClose={close} portal>
        <div className="stack">
          <p className="settings-note" role="alert">Your organization is deleted, but Adport could not delete your login. If you belong to no other organization, contact support to have your login removed.</p>
          <div className="settings-row-actions settings-dialog-actions">
            <Button type="button" className="button secondary" onClick={close}>Close</Button>
          </div>
        </div>
      </Dialog> : open ? <Dialog title={`Delete ${subject}?`} onClose={close} portal>
        <div className="stack">
          <p className="settings-note">This permanently deletes the {subject}’s credentials, memberships, API keys, pending approvals, and audit history.</p>
          {isDefaultProject ? <p className="settings-note">A paid subscription ends immediately, without a refund for the remaining time. If you belong to no other organization, your Adport login is deleted too. Remove the other projects before deleting this organization.</p> : null}
          <p className="settings-note">Adport also revokes its Google access, unless another project may use the same Google login. Remove Adport’s access to other platforms in their own settings.</p>
          <label className="field">
            <span className="field-label">Type DELETE to confirm</span>
            <Input value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={busy} autoComplete="off" />
          </label>
          {error ? <p className="field-error" role="alert">{error}</p> : null}
          <div className="settings-row-actions settings-dialog-actions">
            <Button type="button" className="button secondary" disabled={busy} onClick={close}>Cancel</Button>
            <Button type="button" className="button danger" disabled={confirmation !== 'DELETE'} pending={busy}
              pendingLabel="Deleting…" onClick={() => void deleteOrganization()}>Permanently delete {subject}</Button>
          </div>
        </div>
      </Dialog> : null}
    </div>
  );
}
