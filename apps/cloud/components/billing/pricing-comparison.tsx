import Link from 'next/link';
import catalog from '@/lib/billing/plan-catalog.json';
import type { PlanId } from '@/lib/billing/plans';
import type { UpgradePlanId } from '@/lib/billing/plan-limit';
import { PlanCard } from './plan-card';
import { PricingFeatureTable } from './pricing-feature-table';
import { Button, Disclosure } from '../ui/controls';

export const PAID_PLAN_IDS = ['pro', 'growth', 'business'] as const;
export type PaidPlanId = typeof PAID_PLAN_IDS[number];

export function PricingComparison({ checkout = false, currentPlanId, requestedPlan, interval, onIntervalChange, actions, notes, canManageBilling, freeAction, context, idPrefix = 'billing', showHeading = true, variant, monitoring, onEnterpriseContact }: {
  currentPlanId: PlanId; requestedPlan?: UpgradePlanId; interval: 'monthly' | 'annual';
  onIntervalChange: (interval: 'monthly' | 'annual') => void;
  actions: Partial<Record<PaidPlanId, React.ReactNode>>; notes?: Partial<Record<PaidPlanId, React.ReactNode>>;
  canManageBilling: boolean; freeAction?: React.ReactNode; context?: React.ReactNode;
  idPrefix?: string; showHeading?: boolean;
  variant: 'dashboard' | 'paywall';
  checkout?: boolean; monitoring?: boolean;
  onEnterpriseContact?: () => void;
}) {
  const paywall = variant === 'paywall';
  const plans = paywall && requestedPlan && requestedPlan !== 'enterprise'
    ? [requestedPlan, ...PAID_PLAN_IDS.filter(id => id !== requestedPlan)] : PAID_PLAN_IDS;
  const free = freeAction ?? (currentPlanId === 'free' ? <span className="pricing-action pricing-action-current">Current plan</span> : <Link className="pricing-action" href="/dashboard/accounts">View your accounts</Link>);
  const comparison = <PricingFeatureTable idPrefix={idPrefix} interval={interval} actions={paywall ? {} : { ...actions, free: free }} />;
  return <section className="cloud-pricing pricing-surface" aria-label="Available plans" aria-labelledby={showHeading ? `${idPrefix}-pricing-title` : undefined}>
    {context}
    <div className="pricing-toolbar">
    {showHeading ? <div className="pricing-heading"><h2 id={`${idPrefix}-pricing-title`}>Choose your plan</h2><p>One price for all projects in your organization.</p></div> : null}
    <div className="pricing-billing" role="group" aria-label="Billing interval"><Button type="button" aria-pressed={interval === 'monthly'} onClick={() => onIntervalChange('monthly')}>Monthly</Button><Button type="button" aria-pressed={interval === 'annual'} onClick={() => onIntervalChange('annual')}>Yearly <span>Save 2 months</span></Button></div>
    </div>
    <div className="pricing-cards">
      {variant === 'dashboard' && <PlanCard planId="free" interval={interval} action={free} />}
      {plans.map(id => <PlanCard key={id} planId={id} interval={interval} monitoring={monitoring} featured={(requestedPlan ?? 'growth') === id} badge={requestedPlan === id && currentPlanId !== id ? 'Recommended' : undefined} action={actions[id]} note={notes?.[id]} />)}
    </div>
    {checkout && <p className="pricing-shared-note">Charged at checkout · Cancel anytime</p>}
    <p className="pricing-shared-note pricing-paid-features">All plans include approvals, budget limits, unlimited projects and unlimited read-only viewers.</p>
    <Disclosure className="pricing-details" label="Compare all features">{comparison}</Disclosure>

    {!paywall || requestedPlan === 'enterprise' ? <div className="pricing-enterprise" data-requested={requestedPlan === 'enterprise'}><div><p className="pricing-eyebrow">Enterprise</p><h3>Need higher limits?</h3><p>{monitoring ? 'Unlimited alerts, hourly checks and unlimited scheduled reports.' : `More than ${catalog.business.maxActiveAccounts} active accounts or ${catalog.business.maxMembers} editing members? Enterprise includes SAML single sign-on and custom limits.`}</p></div>{canManageBilling ? <a className="pricing-action" href="mailto:yannick@adport.dev?subject=Adport%20custom%20plan" onClick={onEnterpriseContact}>Talk to us</a> : <p>Ask your organization owner about a custom plan.</p>}</div> : null}
  </section>;
}
