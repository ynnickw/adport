'use client';

import { Fragment, useState, type ComponentProps } from 'react';
import { PAID_PLAN_IDS, PricingComparison } from './pricing-comparison';
import { isPlanUpgrade, type PlanLimitKind } from '@/lib/billing/plan-limit';
import { PaywallImpression, useBillingAnalytics } from '../product-analytics/billing-analytics';

type Interval = 'monthly' | 'annual';
type PricingProps = ComponentProps<typeof PricingComparison>;
type Props = Pick<PricingProps, 'currentPlanId' | 'requestedPlan' | 'canManageBilling' | 'freeAction' | 'context'> & {
  initialInterval: Interval;
  billingLinks: Record<Interval, string>;
  actions: Record<Interval, PricingProps['actions']>;
  notes: Record<Interval, PricingProps['notes']>;
  checkout?: Record<Interval, boolean>;
  intent?: PlanLimitKind;
};

export function DashboardPricing({ initialInterval, billingLinks, actions, notes, intent, checkout, ...comparison }: Props) {
  const [interval, setInterval] = useState(initialInterval);
  const track = useBillingAnalytics();
  function selectInterval(next: Interval) {
    if (next === interval) return;
    setInterval(next);
    window.history.replaceState(null, '', billingLinks[next]);
  }
  const selectedActions: PricingProps['actions'] = {};
  // Each interval has its own server action and form state.
  for (const id of PAID_PLAN_IDS) selectedActions[id] = <Fragment key={interval}>{actions[interval][id]}</Fragment>;
  return <div className="dashboard-pricing">
    {intent && comparison.requestedPlan ? <PaywallImpression limit_kind={intent} recommended_plan={comparison.requestedPlan} source="billing_page" /> : null}
    <PricingComparison {...comparison} variant="dashboard" checkout={checkout?.[interval]} interval={interval} onIntervalChange={selectInterval} actions={selectedActions} notes={notes[interval]}
      onEnterpriseContact={() => { if (isPlanUpgrade(comparison.currentPlanId, 'enterprise')) track({ event: 'upgrade_clicked', limit_kind: intent, target_plan: 'enterprise', source: 'billing_page', interval, action: 'contact' }); }} />
  </div>;
}
