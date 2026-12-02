'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/controls';
import { useToast } from '@/components/toast';

export function ApproveButton({ projectId, pendingId, showReceipt = false }: { projectId: string; pendingId: string; showReceipt?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState('');
  const [error, setError] = useState('');

  async function approve() {
    setPending(true);
    setError('');
    try {
      const response = await fetch(`/api/approvals/${pendingId}?` + new URLSearchParams({ projectId }), { method: 'POST' });
      const result = await response.json();
      if (!response.ok) {
        setError(response.status < 500 && typeof result.error === 'string' ? result.error : 'Check the audit history before trying again.');
        return;
      }
      const message = result.status === 'processing' ? 'Submitted for processing.' : result.status === 'applied_with_warnings'
        ? 'Applied with warnings. See audit history.' : 'Change applied.';
      setReceipt(message);
      if (!showReceipt) {
        toast(message);
        router.refresh();
      }
    } catch {
      setError('The result could not be confirmed. Check the audit history before trying again.');
    } finally {
      setPending(false);
    }
  }

  if (showReceipt && receipt) return <strong role="status">{receipt}</strong>;
  return <div>
    <Button type="button" className="button small" aria-describedby={`summary-${pendingId}`}
      pending={pending} pendingLabel="Applying…" disabled={Boolean(receipt || error)}
      onClick={() => void approve()}>Approve and apply</Button>
    {error ? <p className="field-error" role="alert">{error}</p> : null}
  </div>;
}
