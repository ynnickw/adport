'use client';

import { useState } from 'react';
import { Button } from '../ui/controls';
import { PlanLimitModal } from './plan-limit-modal';
import { useUpgradeContext } from './upgrade-context';
import { recommendUpgradePlan, type PlanLimitDetails, type PlanLimitKind, type PlanRequirements } from '@/lib/billing/plan-limit';
import catalog from '@/lib/billing/plan-catalog.json';

export function UpgradeButton({ kind, message, required, label, className = 'inline-upgrade-button', disabled }: {
  kind: PlanLimitKind; message: string; required?: number; label?: string; className?: string; disabled?: boolean;
}) {
  const context = useUpgradeContext();
  const [open, setOpen] = useState(false);
  const requirement = { active_accounts: 'activeAccounts', members: 'members', retention: 'retentionDays', alerts: 'alerts', scheduled_reports: 'scheduledReports' } as const;
  const requirements: PlanRequirements = { [requirement[kind]]: required };
  const limit: PlanLimitDetails = { kind, message, currentPlan: catalog[context.planId].name, recommendedPlan: recommendUpgradePlan(context.planId, requirements) };
  return <><Button className={className} type="button" disabled={disabled} onClick={event => { event.currentTarget.focus({ preventScroll: true }); setOpen(true); }}>{label ?? 'Compare plans'}</Button>{open ? <PlanLimitModal limit={limit} source="compare_modal" onClose={() => setOpen(false)} /> : null}</>;
}
