'use client';

import { startTransition, useActionState, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/controls';
import type { BillingActionState } from './actions';
import { useConfirm } from '@/components/ui/use-confirm';
import { useBillingAnalytics } from '@/components/product-analytics/billing-analytics';
import type { UpgradeClickedEvent } from '@/lib/product-analytics/analytics-events';

export function BillingForm({ action, label, pendingLabel, className, confirmation, analytics, checkout }: {
  action: (state: BillingActionState, form: FormData) => Promise<BillingActionState>;
  label: string;
  pendingLabel: string;
  className: string;
  confirmation?: { title: string; description: string; confirmLabel: string };
  checkout?: boolean;
  analytics?: UpgradeClickedEvent;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [confirm, dialog] = useConfirm();
  const [euBusiness, setEuBusiness] = useState(false);
  const [identity, setIdentity] = useState<Record<string, string>>({});
  const track = useBillingAnalytics();
  const submission = useRef<FormData | null>(null);
  const [retries, setRetries] = useState(0);
  const verifying = state.vatPending && retries < 24;
  useEffect(() => {
    if (!verifying || pending || !submission.current) return;
    const data = submission.current;
    const timer = window.setTimeout(() => {
      startTransition(() => {
        setRetries(count => count + 1);
        formAction(data);
      });
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [verifying, pending, formAction, retries]);
  function submit(event: FormEvent<HTMLFormElement>) {
    if (pending || verifying) { event.preventDefault(); return; }
    if (checkout) {
      submission.current = new FormData(event.currentTarget);
      setRetries(0);
    }
    if (!confirmation) { if (analytics) track(analytics); return; }
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void confirm(confirmation).then(accepted => { if (accepted) { if (analytics) track(analytics); startTransition(() => formAction(data)); } });
  }
  return <form action={formAction} onSubmit={submit} className="billing-action-form">
    {dialog}
    {checkout ? <div className="checkout-vat">
      <label><input type="checkbox" name="euBusiness" disabled={pending || verifying} checked={euBusiness} onChange={event => setEuBusiness(event.target.checked)} /> Add an EU VAT ID</label>
      {euBusiness ? <fieldset disabled={pending || verifying}>
        <legend>Registered billing details</legend>
        {Object.entries({ company: 'Legal business name', street: 'Street and number', city: 'City', postal: 'Postal code', vat: 'EU VAT ID with country prefix' }).map(([key, label]) =>
          <label key={key}>{label}<input required name={key} maxLength={key === 'postal' ? 20 : key === 'vat' ? 32 : 120}
            value={identity[key] ?? ''} onChange={event => setIdentity({ ...identity, [key]: event.target.value })} /></label>)}
        <p>We use the VAT prefix as your billing country. Stripe verifies your VAT ID before payment.</p>
      </fieldset> : null}
    </div> : null}
    {state.vatPending ? <p role="status">{verifying || pending ? 'Checking your VAT ID automatically…' : 'VAT verification is taking longer than expected. Please retry shortly.'}</p> : null}
    {state.error ? <p role="alert" className="field-error">{state.error}</p> : null}
    <Button type="submit" pending={pending || verifying} pendingLabel={verifying || (euBusiness && pending) ? 'Verifying VAT…' : pendingLabel} className={className}>{checkout && euBusiness ? 'Verify and continue' : label}</Button>
  </form>;
}
