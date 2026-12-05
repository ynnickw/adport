'use client';

import { Button } from '@/components/ui/controls';

import { startTransition, useActionState, useEffect, useRef, useState, type FormEvent } from 'react';
import { useToast } from '../ui/toast';
import type { WorkspaceActionState } from '@/app/dashboard/projects/actions';
import { useConfirm } from '../ui/use-confirm';
import { PlanLimitModal } from '../billing/plan-limit-modal';
import type { PlanLimitDetails } from '@/lib/billing/plan-limit';

export function WorkspaceForm({ action, children, label = 'Save changes', danger = false, secondary = false, disabled = false, pendingLabel = 'Saving…', confirmation, successMessage, resetOnSuccess = false }: {
  action: (state: WorkspaceActionState, form: FormData) => Promise<WorkspaceActionState>;
  children: React.ReactNode;
  label?: string;
  danger?: boolean;
  secondary?: boolean;
  disabled?: boolean;
  pendingLabel?: string;
  confirmation?: { title: string; description: string; confirmLabel: string };
  successMessage?: string;
  resetOnSuccess?: boolean;
}) {
  const [confirm, confirmationDialog] = useConfirm();
  const [dismissedLimit, setDismissedLimit] = useState<PlanLimitDetails>();
  const [state, formAction, pending] = useActionState(action, {});
  const toast = useToast();
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!state.success) return;
    if (resetOnSuccess) form.current?.reset();
    toast(successMessage ?? state.success);
  }, [state, resetOnSuccess, successMessage, toast]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || disabled) return;
    const data = new FormData(event.currentTarget);
    if (!confirmation) { startTransition(() => formAction(data)); return; }
    void confirm(confirmation).then(accepted => {
      if (accepted) startTransition(() => formAction(data));
    });
  }
  return (
    <form ref={form} action={formAction} onSubmit={submit} className="form workspace-form">
      {confirmationDialog}
      <PlanLimitModal limit={state.planLimit !== dismissedLimit ? state.planLimit : undefined} onClose={() => setDismissedLimit(state.planLimit)} />
      {children}
      {!pending && state.error ? <p className="field-error" role="alert">{state.error}</p> : null}
      <div className="workspace-form-actions"><Button type="submit" className={`button${danger ? ' danger' : secondary ? ' secondary small' : ''}`} disabled={disabled} pending={pending} pendingLabel={pendingLabel}>{label}</Button>
      </div>
    </form>
  );
}
