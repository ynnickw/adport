'use client';

import { startTransition, useActionState, type FormEvent } from 'react';
import { Button } from '@/components/ui/controls';
import type { BillingActionState } from './actions';
import { useConfirm } from '@/components/ui/use-confirm';
import { useBillingAnalytics } from '@/components/product-analytics/billing-analytics';
import type { UpgradeClickedEvent } from '@/lib/product-analytics/analytics-events';

export function BillingForm({ action, label, pendingLabel, className, confirmation, analytics, returnToSelection }: {
  action: (state: BillingActionState, form: FormData) => Promise<BillingActionState>;
  label: string;
  pendingLabel: string;
  className: string;
  confirmation?: { title: string; description: string; confirmLabel: string };
  analytics?: UpgradeClickedEvent;
  returnToSelection?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [confirm, dialog] = useConfirm();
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
    {returnToSelection ? <input type="hidden" name="return_to_selection" value="1" /> : null}
    {state.error ? <p role="alert" className="field-error">{state.error}</p> : null}
    <Button type="submit" pending={pending} pendingLabel={pendingLabel} className={className}>{label}</Button>
  </form>;
}
