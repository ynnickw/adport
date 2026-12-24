'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { readableSummary, readableText } from '@/lib/dashboard/readable-summary';
import { ADMIN_APPROVAL_NOTE } from '@/lib/brief/access';
import { ApproveButton } from '../approvals/approve-button';

interface Preview { pending: string; summary: string; expires: string; changes: string[]; coercions: string[]; notes?: string[]; serverValidated: boolean; approvable: boolean }

export function FindingActions({ projectId, finding }: { projectId: string; finding?: { id: string; updatedAt: string; actionable?: boolean } }) {
  const router = useRouter();
  const [preview, setPreview] = useState<Preview>();
  const [dismiss, setDismiss] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(action: 'audit' | 'preview' | 'dismiss') {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/dashboard/findings?' + new URLSearchParams({ projectId }), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, id: finding?.id, updatedAt: finding?.updatedAt }),
      });
      const data = await response.json();
      if (!response.ok) { setMessage(data.error || 'Request failed.'); return; }
      setPreview(data.preview);
      setMessage(data.message ?? '');
      if (!data.preview) router.refresh();
    } catch { setMessage('Request interrupted. Refresh before retrying.'); }
    finally { setBusy(false); }
  }
  return <div className="finding-actions">
    {!finding ? <button className="button small" disabled={busy} onClick={() => run('audit')}>{busy ? 'Checking accounts…' : 'Run audit'}</button>
      : preview ? <div className="review-preview">
        <strong id={'summary-' + preview.pending}>{readableSummary(preview.summary)}</strong>
        {[...preview.changes, ...preview.coercions, ...(preview.notes ?? [])].map((line,i) => <p key={i}>{readableText(line)}</p>)}
        <p>{preview.serverValidated ? 'Checked by the platform' : 'Not applied yet'} · Expires {new Date(preview.expires).toLocaleTimeString()}</p>
        {preview.approvable ? <ApproveButton key={preview.pending} projectId={projectId} pendingId={preview.pending} finding={finding} />
          : <p>{ADMIN_APPROVAL_NOTE} It is waiting under <Link href="/dashboard/approvals">Approvals</Link>.</p>}
        <button className="link-button" onClick={() => setPreview(undefined)}>Close preview</button>
      </div> : dismiss ? <>
        <span>Future audits will skip this finding.</span>
        <button className="button secondary small" disabled={busy} onClick={() => run('dismiss')}>Confirm dismissal</button>
        <button className="link-button" disabled={busy} onClick={() => setDismiss(false)}>Cancel</button>
      </> : <>
        {finding.actionable && <button className="button secondary small" disabled={busy} onClick={() => run('preview')}>{busy ? 'Checking…' : 'Preview pause'}</button>}
        <button className="link-button" disabled={busy} onClick={() => setDismiss(true)}>Dismiss</button>
      </>}
    {message && <span role="status">{message}</span>}
  </div>;
}
