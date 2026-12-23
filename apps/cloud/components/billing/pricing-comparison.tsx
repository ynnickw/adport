import { PiArrowDown } from 'react-icons/pi';
import Link from 'next/link';
import catalog from '@/lib/billing/plan-catalog.json';
import type { PlanId } from '@/lib/billing/plans';
import type { UpgradePlanId } from '@/lib/billing/plan-limit';
import { PlanCard } from './plan-card';
import { PricingEcosystem } from './pricing-integrations';
import { PricingFeatureTable } from './pricing-feature-table';
import { Button, Disclosure } from '../ui/controls';

export const PAID_PLAN_IDS = ['operator', 'premium', 'agency'] as const;
export type PaidPlanId = typeof PAID_PLAN_IDS[number];

export function PricingComparison({ checkout = false, currentPlanId, requestedPlan, interval, billingLinks, onIntervalChange, actions, notes, canManageBilling, freeAction, context, idPrefix = 'billing', secondaryAction, showHeading = true, variant = 'full', monitoring, onEnterpriseContact }: {
  currentPlanId: PlanId; requestedPlan?: UpgradePlanId; interval: 'monthly' | 'annual';
  billingLinks?: { monthly: string; annual: string }; onIntervalChange?: (interval: 'monthly' | 'annual') => void;
  actions: Partial<Record<PaidPlanId, React.ReactNode>>; notes?: Partial<Record<PaidPlanId, React.ReactNode>>;
  canManageBilling: boolean; freeAction?: React.ReactNode; context?: React.ReactNode;
  idPrefix?: string; secondaryAction?: React.ReactNode; showHeading?: boolean;
  variant?: 'full' | 'dashboard' | 'paywall';
  checkout?: boolean; monitoring?: boolean;
  onEnterpriseContact?: () => void;
}) {
  const compact = variant !== 'full';
  const paywall = variant === 'paywall';
  const plans = paywall && requestedPlan && requestedPlan !== 'enterprise'
    ? [requestedPlan, ...PAID_PLAN_IDS.filter(id => id !== requestedPlan)] : PAID_PLAN_IDS;
  const free = freeAction ?? (currentPlanId === 'reader' ? <span className="pricing-action pricing-action-current">Current plan</span> : <Link className="pricing-action" href="/dashboard/accounts">View your accounts</Link>);
  const comparison = <PricingFeatureTable idPrefix={idPrefix} interval={interval} actions={paywall ? {} : { ...actions, reader: free }} />;
  return <section className="cloud-pricing pricing-surface" aria-label="Available plans" aria-labelledby={showHeading ? `${idPrefix}-pricing-title` : undefined}>
    {context}
    <div className="pricing-toolbar">
    {showHeading ? <div className="pricing-heading">{!compact ? <p className="pricing-eyebrow">Adport Cloud pricing</p> : null}<h2 id={`${idPrefix}-pricing-title`}>{compact ? 'Choose your plan' : 'One organization. Your whole team in control.'}</h2><p>{compact ? 'One price for all projects in your organization.' : 'Unlimited projects, free read-only viewers, and fixed pricing with no percentage of ad spend.'}</p></div> : null}
    <div className="pricing-billing" role="group" aria-label="Billing interval">{billingLinks ? <><Link href={billingLinks.monthly} aria-current={interval === 'monthly' ? 'true' : undefined}>Monthly</Link><Link href={billingLinks.annual} aria-current={interval === 'annual' ? 'true' : undefined}>Yearly <span>Save 2 months</span></Link></> : <><Button type="button" aria-pressed={interval === 'monthly'} onClick={() => onIntervalChange?.('monthly')}>Monthly</Button><Button type="button" aria-pressed={interval === 'annual'} onClick={() => onIntervalChange?.('annual')}>Yearly <span>Save 2 months</span></Button></>}</div>
    </div>
    <div className="pricing-cards">
      {variant === 'dashboard' && <PlanCard planId="reader" interval={interval} compact action={free} />}
      {plans.map(id => <PlanCard key={id} planId={id} interval={interval} compact={compact} monitoring={monitoring} featured={requestedPlan ? requestedPlan === id : compact ? false : id === 'premium'} badge={requestedPlan === id && currentPlanId !== id || (!compact && !requestedPlan && id === 'premium') ? 'Recommended' : undefined} action={actions[id]} note={notes?.[id]} />)}
    </div>
    {checkout && <p className="pricing-shared-note">Charged at checkout · Cancel anytime</p>}
    {compact ? <p className="pricing-shared-note pricing-paid-features">All plans include approvals, budget limits, unlimited projects and unlimited read-only viewers.</p> : null}
    {!compact && <div className="pricing-free"><div><span className="pricing-free-label">Free</span><h3>Manage your ads for free.</h3><p>{catalog.reader.maxActiveAccounts} active ad accounts · {catalog.reader.maxMembers} editor · {catalog.reader.maxRetentionDays}-day audit history. Unlimited projects and free read-only viewers.</p></div><div><div className="pricing-amount"><strong>€0</strong><span>forever</span></div>{free}<span className="pricing-trial-note">No card required</span></div></div>}
    {!compact ? <><PricingEcosystem /><div className="pricing-next"><a className="pricing-compare-link" href={`#${idPrefix}-compare-plans`}>Compare all features <PiArrowDown className="inline-icon" aria-hidden="true" /></a>{secondaryAction}</div><p className="pricing-shared-note">Prices are per organization. Active accounts and editing members are shared across its projects. Viewers can see results, but cannot change ads.</p>{comparison}</> : <Disclosure className="pricing-details" label="Compare all features">{comparison}</Disclosure>}

    {!paywall || requestedPlan === 'enterprise' ? <div className="pricing-enterprise" data-requested={requestedPlan === 'enterprise'}><div><p className="pricing-eyebrow">Enterprise</p><h3>Need higher limits?</h3><p>{monitoring ? 'Unlimited alerts, hourly checks and unlimited scheduled reports.' : `More than ${catalog.agency.maxActiveAccounts} active accounts or ${catalog.agency.maxMembers} editing members? Enterprise includes SAML single sign-on and custom limits.`}</p></div>{canManageBilling ? <a className="pricing-action" href="mailto:yannick@adport.dev?subject=Adport%20custom%20plan" onClick={onEnterpriseContact}>Talk to us</a> : <p>Ask your organization owner about a custom plan.</p>}</div> : null}
    {!compact ? <p className="pricing-local">Prefer to host it yourself? The open-source CLI and local MCP server remain free. <a href="https://github.com/ynnickw/adport" target="_blank" rel="noreferrer">Explore the source</a>.</p> : null}
  </section>;
}
