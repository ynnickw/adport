'use client';

import { startTransition, useActionState, useState, type FormEvent } from 'react';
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
  function submit(event: FormEvent<HTMLFormElement>) {
    if (pending) { event.preventDefault(); return; }
    if (!confirmation) { if (analytics) track(analytics); return; }
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void confirm(confirmation).then(accepted => { if (accepted) { if (analytics) track(analytics); startTransition(() => formAction(data)); } });
  }
  return <form action={formAction} onSubmit={submit} className="billing-action-form">
    {dialog}
    {checkout ? <div className="checkout-vat">
      <label><input type="checkbox" name="euBusiness" checked={euBusiness} onChange={event => setEuBusiness(event.target.checked)} /> Add an EU VAT ID</label>
      {euBusiness ? <fieldset>
        <legend>Registered billing details</legend>
        {Object.entries({ company: 'Legal business name', street: 'Street and number', city: 'City', postal: 'Postal code', vat: 'EU VAT ID with country prefix' }).map(([key, label]) =>
          <label key={key}>{label}<input required name={key} maxLength={key === 'postal' ? 20 : key === 'vat' ? 32 : 120}
            value={identity[key] ?? ''} onChange={event => setIdentity({ ...identity, [key]: event.target.value })} /></label>)}
        <p>We use the VAT prefix as your billing country. We verify your details before payment.</p>
      </fieldset> : null}
    </div> : null}
    {state.error ? <p role="alert" className="field-error">{state.error}</p> : null}
    <Button type="submit" pending={pending} pendingLabel={pendingLabel} className={className}>{checkout && euBusiness ? 'Verify and continue' : label}</Button>
  </form>;
}
