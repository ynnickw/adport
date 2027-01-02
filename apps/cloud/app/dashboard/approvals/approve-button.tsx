'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/controls';
import { useToast } from '@/components/ui/toast';

const holdDurationMs = 900;

/** Approve needs a hold, because it changes an ad account. Decline is one click, because it changes nothing. */
export function ApproveButton({ projectId, pendingId, finding, showReceipt = false }: { projectId: string; pendingId: string; finding?: { id: string; updatedAt: string }; showReceipt?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState<'apply' | 'decline'>();
  const [receipt, setReceipt] = useState('');
  const [error, setError] = useState('');
  const [holding, setHolding] = useState(false);
  const attempted = useRef(false);

  async function decide(decision: 'apply' | 'decline') {
    if (attempted.current) return;
    attempted.current = true;
    setPending(decision);
    setError('');
    try {
      const response = finding ? await fetch('/api/dashboard/findings?' + new URLSearchParams({ projectId }), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply', pending: pendingId, id: finding.id, updatedAt: finding.updatedAt }),
      }) : await fetch(`/api/approvals/${pendingId}?` + new URLSearchParams({ projectId }), { method: decision === 'decline' ? 'DELETE' : 'POST' });
      const result = await response.json();
      if (!response.ok) {
        setError(response.status < 500 && typeof result.error === 'string' ? result.error : 'Check the audit history before trying again.');
        return;
      }
      const message = result.status === 'declined' ? 'Declined. Nothing was changed.' : result.status === 'processing' ? 'Submitted for processing.' : result.status === 'applied_with_warnings'
        ? 'Applied with warnings. See audit history.' : 'Change applied.';
      setReceipt(message);
      if (!showReceipt) {
        toast(message);
        router.refresh();
      }
    } catch {
      setError('The result could not be confirmed. Check the audit history before trying again.');
    } finally {
      setPending(undefined);
    }
  }

  if (showReceipt && receipt) return <strong role="status">{receipt}</strong>;
  const closed = Boolean(receipt || error);
  return <div className="ticket-actions">
    <HoldToApply description={`summary-${pendingId}`} label="Hold to apply" pending={pending === 'apply'}
      disabled={closed || pending === 'decline'} onApply={() => void decide('apply')} onHolding={setHolding} />
    {finding ? null : <Button type="button" className="button secondary ticket-decline" aria-describedby={`summary-${pendingId}`}
      pending={pending === 'decline'} pendingLabel="Declining…" disabled={closed || holding || pending === 'apply'} onClick={() => void decide('decline')}>Decline</Button>}
    {error ? <p className="field-error" role="alert">{error}</p> : null}
  </div>;
}

export function HoldToApply({ description, label, pending, disabled, onApply, onHolding }: {
  description: string; label: string; pending: boolean; disabled: boolean; onApply: () => void; onHolding?: (holding: boolean) => void;
}) {
  const [holding, setHolding] = useState(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const interacted = useRef(false);

  useEffect(() => {
    const cancel = () => cancelHold();
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      clearTimeout(holdTimer.current);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, []);

  function cancelHold() {
    clearTimeout(holdTimer.current);
    holdTimer.current = undefined;
    setHolding(false); onHolding?.(false);
  }

  function beginHold() {
    if (holdTimer.current !== undefined || disabled || pending) return;
    interacted.current = true;
    setHolding(true); onHolding?.(true);
    holdTimer.current = setTimeout(() => {
      cancelHold();
      onApply();
    }, holdDurationMs);
  }

  return <Button type="button" className="button ticket-hold" aria-describedby={description}
      aria-description={pending ? undefined : 'Hold for 0.9 seconds to apply. Release to cancel.'}
      pending={pending} pendingLabel="Applying…" disabled={disabled}
      data-holding={holding || undefined}
      onPointerDown={event => {
        if (event.button !== 0 || event.isPrimary === false) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        beginHold();
      }}
      onPointerMove={event => {
        if (holdTimer.current === undefined) return;
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) cancelHold();
      }}
      onPointerUp={cancelHold} onPointerLeave={cancelHold} onPointerCancel={cancelHold}
      onLostPointerCapture={cancelHold} onBlur={cancelHold}
      onKeyDown={event => {
        if (event.key === 'Escape') cancelHold();
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        if (!event.repeat) beginHold();
      }}
      onKeyUp={event => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        cancelHold();
      }}
      onContextMenu={event => event.preventDefault()}
      onClick={event => {
        // As in the widget, assistive activation has no press and release events.
        if (event.detail === 0 && !interacted.current) onApply();
      }}
    >{label}</Button>;
}
