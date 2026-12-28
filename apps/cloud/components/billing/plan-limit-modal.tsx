'use client';

import { markSelectionReturn } from './selection-return';
import { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { Button } from '../ui/controls';
import { Dialog } from '../ui/dialog';
import { billingUpgradePath, isPlanUpgrade, PLAN_LIMIT_TITLES, type PlanLimitDetails } from '@/lib/billing/plan-limit';
import catalog from '@/lib/billing/plan-catalog.json';
import { PricingComparison, PAID_PLAN_IDS, type PaidPlanId } from './pricing-comparison';
import { useUpgradeContext } from './upgrade-context';
import { BillingForm } from '@/app/dashboard/billing/billing-form';
import { startProjectSubscriptionForm, changeProjectSubscriptionForm, currentProjectBilling, openProjectBillingPortalForm, type ProjectBilling } from '@/app/dashboard/billing/actions';
import { planChangeLabel } from '@/lib/billing/plan-change';
import { Notice } from '../ui/feedback';
import { useToast } from '../ui/toast';
import { PaywallImpression, useBillingAnalytics } from '../product-analytics/billing-analytics';
import type { UpgradeClickedEvent } from '@/lib/product-analytics/analytics-events';
import type { BillingInterval } from '@/lib/billing/plans';

interface Selection { id: string; projectId: string; added: number; saveLater: () => void }

export function PlanLimitModal({ limit, onClose, selection, source = 'limit_modal' }: { limit?: PlanLimitDetails; selection?: Selection; onClose: () => void; source?: 'limit_modal' | 'compare_modal' }) {
  return limit ? <UpgradePaywall key={`${limit.kind}:${limit.recommendedPlan}:${limit.message}`} selection={selection} limit={limit} onClose={onClose} source={source} /> : null;
}

function UpgradePaywall({ limit, selection, onClose, source }: { limit: PlanLimitDetails; selection?: Selection; onClose: () => void; source: 'limit_modal' | 'compare_modal' }) {
  const context = useUpgradeContext();
  const id = useId();
  const [compare, setCompare] = useState(false);
  function remember() {
    if (selection) markSelectionReturn(selection.projectId, selection.id);
  }
  const [chosenInterval, setChosenInterval] = useState<BillingInterval>();
  const [currentBilling, setCurrentBilling] = useState<ProjectBilling>();
  const interval = chosenInterval ?? currentBilling?.interval ?? 'monthly';
  const [copyFailedFor, setCopyFailedFor] = useState<PaidPlanId>();
  const toast = useToast();
  const track = useBillingAnalytics();
  const canManage = context.canManageBilling;
  const projectId = context.projectId ?? limit.projectId;
  const canChangeSubscription = canManage && Boolean(context.billingOptions?.hasSubscription && context.billingOptions.portalAvailable);
  // Without an explicit choice, the billing page starts from the subscription's own interval.
  const path = (plan = limit.recommendedPlan) => billingUpgradePath({ ...limit, recommendedPlan: plan, projectId }) + (chosenInterval ? '&billing=' + chosenInterval : '');
  useEffect(() => {
    if (!canChangeSubscription) return;
    let active = true;
    void currentProjectBilling(projectId).catch(() => ({ interval: null, hold: null })).then(current => { if (active) setCurrentBilling(current); });
    return () => { active = false; };
  }, [canChangeSubscription, projectId]);
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);
  if (context.billingOptions?.managedAnnual) {
    return <Dialog title={PLAN_LIMIT_TITLES[limit.kind]} onClose={onClose} portal>
      <p>{limit.message}</p>
      {canManage ? <a className="button" href="mailto:yannick@adport.dev?subject=Annual%20plan%20limits">Contact Adport about your limits</a>
        : <p>Ask an organization owner to request more capacity from Adport.</p>}
      {selection ? <Button type="button" className="button secondary" onClick={selection.saveLater}>Save for later</Button> : null}
    </Dialog>;
  }
  async function copy(plan: PaidPlanId) {
    track(upgradeInteraction(plan, 'share'));
    try { await navigator.clipboard.writeText(new URL(path(plan), window.location.origin).href); setCopyFailedFor(undefined); toast('Plan link copied.'); }
    catch { setCopyFailedFor(plan); }
  }
  const billingNotice = currentBilling?.hold ? <Notice><p>{currentBilling.hold}</p>
    <BillingForm action={openProjectBillingPortalForm.bind(null, projectId)} label="Manage billing" pendingLabel="Opening billing…" className="button secondary" /></Notice>
    : currentBilling && !currentBilling.interval && !chosenInterval ? <Notice>Your billing cycle could not be loaded, so these are monthly prices. If you pay yearly, choose Yearly in the plan comparison first.</Notice> : null;
  const actions: Partial<Record<PaidPlanId, React.ReactNode>> = {};
  let checkout = false;
  const notes: Partial<Record<PaidPlanId, React.ReactNode>> = {};
  const minimum = limit.recommendedPlan === 'enterprise' ? PAID_PLAN_IDS.length : PAID_PLAN_IDS.indexOf(limit.recommendedPlan);
  function upgradeInteraction(plan: UpgradeClickedEvent['target_plan'], action: UpgradeClickedEvent['action']): UpgradeClickedEvent {
    return { event: 'upgrade_clicked', limit_kind: limit.kind, target_plan: plan, source, interval, action };
  }
  for (const plan of PAID_PLAN_IDS) {
    const className = 'pricing-action' + (plan === limit.recommendedPlan ? ' pricing-action-primary' : '');
    const billing = context.billingOptions;
    const coversRequest = PAID_PLAN_IDS.indexOf(plan) >= minimum;
    if (context.planId === plan) actions[plan] = <span className="pricing-action pricing-action-current">Current plan</span>;
    else if (!coversRequest) actions[plan] = <span className="pricing-action pricing-action-current">Doesn’t cover this request</span>;
    else if (!canManage) actions[plan] = <Button className={className} type="button" onClick={() => void copy(plan)}>Copy {catalog[plan].name} plan link</Button>;
    else if (canChangeSubscription && !currentBilling) actions[plan] = <span className="pricing-action pricing-action-current">Loading billing…</span>;
    else if (currentBilling?.hold) actions[plan] = <span className="pricing-action pricing-action-current">Unavailable for now</span>;
    else if (billing?.hasSubscription) actions[plan] = billing.portalAvailable && billing.available[plan][interval] ? <BillingForm returnToSelection={Boolean(selection)} key={interval} action={changeProjectSubscriptionForm.bind(null, projectId, plan, interval)} label={planChangeLabel(context.planId, plan, interval)} pendingLabel="Opening plan change…" className={className} analytics={isPlanUpgrade(context.planId, plan) ? upgradeInteraction(plan, 'change_plan') : undefined} /> : <span className="pricing-action pricing-action-current">Billing unavailable</span>;
    else if (billing?.available[plan][interval]) {
      checkout = true;
      actions[plan] = <BillingForm key={interval} action={startProjectSubscriptionForm.bind(null, projectId, plan, interval)} label={selection && !compare ? `Upgrade to ${catalog[plan].name}` : context.planId !== 'free' ? planChangeLabel(context.planId, plan, interval) : `Subscribe to ${catalog[plan].name}`} pendingLabel="Opening checkout…" className={className} analytics={isPlanUpgrade(context.planId, plan) ? upgradeInteraction(plan, 'checkout') : undefined} />;
    } else actions[plan] = <span className="pricing-action pricing-action-current">Checkout unavailable</span>;
    notes[plan] = coversRequest && canManage && context.planId !== plan && billing?.available[plan][interval] && billing.hasSubscription && billing.portalAvailable && !currentBilling?.hold
      ? 'Review changes in the billing portal' : null;
  }
  if (selection && !compare) {
    const plan = catalog[limit.recommendedPlan];
    return <Dialog title={`Add ${selection.added} more account${selection.added === 1 ? '' : 's'}`} onClose={onClose} className="selection-upgrade pricing-surface" portal>
      <PaywallImpression limit_kind={limit.kind} recommended_plan={limit.recommendedPlan} source={source} />
      <p>{limit.message}</p>
      <section className="selection-offer" onSubmitCapture={remember}>
        <div><strong>{plan.name}</strong>{plan.monthlyPriceEur !== null ? <span>{interval === 'annual' ? `€${plan.annualPriceEur} / year` : `€${plan.monthlyPriceEur} / month`}</span> : null}</div>
        <p>{plan.maxActiveAccounts === null ? 'Custom account limits' : `Up to ${plan.maxActiveAccounts} active accounts across all projects`}</p>
        {billingNotice}
        {limit.recommendedPlan !== 'enterprise' ? actions[limit.recommendedPlan] : canManage ? <a href="mailto:yannick@adport.dev?subject=Adport%20custom%20plan" className="button">Talk to us</a> : null}
        {!canManage ? <p>Share the plan with your organization owner. Your choices are saved until authorization expires.</p> : null}
        {copyFailedFor ? <Link href={path(copyFailedFor)}>Open plan details to share</Link> : null}
        <Button type="button" className="link-button" onClick={() => setCompare(true)}>Compare plans and annual pricing</Button>
      </section>
      <div className="selection-options"><Button className="button secondary" type="button" onClick={onClose}>Choose fewer accounts</Button>
        <Button className="link-button" type="button" onClick={selection.saveLater}>Save for later</Button></div>
      <p className="inline-note">You’ll review access after billing. Save for later keeps new accounts disabled.</p>
    </Dialog>;
  }
  return <Dialog title={PLAN_LIMIT_TITLES[limit.kind]} onClose={onClose} className="pricing-paywall pricing-surface" portal>
    {!selection ? <PaywallImpression limit_kind={limit.kind} recommended_plan={limit.recommendedPlan} source={source} /> : null}
    <div className="paywall-scroll" onSubmitCapture={remember}>
      <PricingComparison variant="paywall" checkout={checkout} monitoring={limit.kind === 'alerts' || limit.kind === 'scheduled_reports'} showHeading={false} currentPlanId={context.planId} requestedPlan={limit.recommendedPlan} interval={interval}
        onIntervalChange={value => { setChosenInterval(value); setCopyFailedFor(undefined); }} actions={actions} notes={notes} canManageBilling={canManage} idPrefix={`paywall-${id}`}
        onEnterpriseContact={() => { if (isPlanUpgrade(context.planId, 'enterprise')) track(upgradeInteraction('enterprise', 'contact')); }}
        context={<div className="paywall-context"><p>{limit.message}</p><p className="paywall-plan-context">
          Current plan: <strong>{catalog[context.planId].name}</strong> <span aria-hidden="true">·</span> {canManage ? 'Billed per organization' : 'Only your organization owner can change plans. Share a plan link with them.'}</p>
          {billingNotice}
          {copyFailedFor ? <p className="field-error" role="alert">Copying is unavailable. <Link href={path(copyFailedFor)}>Open plan details and share that page’s address.</Link></p> : null}
        </div>} />
    </div>
    <footer className="paywall-footer"><span>Nothing changes until you confirm in billing.</span>
      <Button className="button secondary" type="button" onClick={onClose}>{context.planId === 'free' ? 'Continue with Free' : `Keep ${catalog[context.planId].name}`}</Button>
    </footer>
  </Dialog>;
}
