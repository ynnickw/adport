import { dashboardPage } from '../load';
import { DashboardLink as Link } from '@/components/dashboard/dashboard-navigation';
import { parsePlanId } from '@/lib/billing/plan-ids';
import { billingConfigured, billingPlanConfigured } from '@/lib/billing/billing';
import { isSelfManaged } from '@/lib/deployment';
import { billingStatus, planChangeHold } from '@/lib/billing/billing-status';
import { BillingForm } from './billing-form';
import { SelectionReturn } from '@/components/billing/selection-return';
import { CheckoutStatus } from './checkout-status';
import { DashboardPageHeader, formatDate } from '@/components/ui/ui';
import { PlanUsage } from '@/components/billing/plan-usage';
import { PAID_PLAN_IDS, type PaidPlanId } from '@/components/billing/pricing-comparison';
import { DashboardPricing } from '@/components/billing/dashboard-pricing';
import { getDashboardEntitlement, getOrganizationUsage } from '@/lib/billing/usage';
import { listOrganizationProjects } from '@/lib/organizations/workspaces';
import { requireDashboardTenant } from '@/lib/auth/dashboard-tenant';
import { PLANS, subscriptionEnded, subscriptionHasAccess, type BillingInterval } from '@/lib/billing/plans';
import { isPlanUpgrade, PLAN_LIMIT_TITLES, recommendUpgradePlan, type PlanLimitKind } from '@/lib/billing/plan-limit';
import type { UpgradeClickedEvent } from '@/lib/product-analytics/analytics-events';
import { changeProjectSubscriptionForm, openProjectBillingPortalForm, startProjectSubscriptionForm } from './actions';
import { selectProjectAction } from '../projects/actions';
import { Button } from '@/components/ui/controls';
import { Notice } from '@/components/ui/feedback';
import { currentBillingDetails } from '@/lib/billing/billing-plan-changes';
import { planChangeLabel } from '@/lib/billing/plan-change';

export const metadata = { title: 'Plan' };

export default dashboardPage('/dashboard/billing', metadata.title, BillingPage);

async function BillingPage({ searchParams }: { searchParams: Promise<{ checkout?: string; billing?: string; plan?: string; intent?: string; projectId?: string; view?: string }> }) {
  const [tenant, query] = await Promise.all([requireDashboardTenant(), searchParams]);
  if (query.projectId && !tenant.projects.some(project => project.id === query.projectId && project.organizationId === tenant.organizationGroupId)) {
    const target = tenant.projects.find(project => project.id === query.projectId);
    const destination = '/dashboard/billing?' + new URLSearchParams({
      ...(query.plan ? { plan: query.plan } : {}), ...(query.intent ? { intent: query.intent } : {}),
      ...(query.billing === 'annual' ? { billing: 'annual' } : {}),
      ...(query.view === 'plans' ? { view: 'plans' } : {}),
    });
    return <main className="page plan-page"><DashboardPageHeader title="Open the right organization" description={target ? `This upgrade is for ${target.organizationName}. Switch to that organization to review its plan.` : 'You do not have access to the organization in this upgrade link. Ask its owner to review the plan.'} />
      {target ? <form action={selectProjectAction}><input type="hidden" name="projectId" value={target.id} /><input type="hidden" name="return_to" value={destination} /><Button type="submit" className="button">View {target.organizationName} plans</Button></form> : <Link className="button secondary" href="/dashboard/billing">View your current plan</Link>}
    </main>;
  }
  const [entitlement, usage] = await Promise.all([getDashboardEntitlement(tenant.organizationId), getOrganizationUsage(tenant.organizationId)]);
  if (isSelfManaged()) {
    return <main className="page plan-page settings-page">
      <DashboardPageHeader title="Self-managed instance" description="This installation is operated independently. Adport Cloud subscriptions and hosted billing are not used." />
      <section className="settings-section">
        <h2>Capacity and access</h2>
        <p>Organization capacity is configured by your instance operator. Project roles, provider permissions, approvals and spending policies are unchanged.</p>
        {entitlement.plan.id === 'free' ? <p className="inline-note">Ask your instance operator to complete the self-managed organization setup.</p> : null}
        <a href="/source">Corresponding source and license</a>
      </section>
      <PlanUsage plan={entitlement.plan} usage={usage} organizationName={tenant.organizationGroupName} canManage={false} currentProjectId={tenant.organizationId} />
    </main>;
  }
  if (entitlement.managedAnnual) {
    return <main className="page plan-page settings-page">
      <DashboardPageHeader title="Annual billing" description="Adport manages your annual agreement. Stripe handles payment and invoicing." />
      <section className="settings-section">
        <h2>{entitlement.plan.name} access</h2>
        {!entitlement.providerSubscriptionId && <p>Your current access stays in place while we set up your subscription.</p>}
        {entitlement.status === 'past_due' && <p>Payment is overdue. Use the link in your Stripe invoice or contact Adport for help.</p>}
        {entitlement.cancelAtPeriodEnd && <p>Your subscription is scheduled to end at the end of its billing period.</p>}
        <p>Contact Adport to change your limits, update invoice details or discuss renewal.</p>
      </section>
      <PlanUsage plan={entitlement.plan} usage={usage} organizationName={tenant.organizationGroupName} canManage={false} currentProjectId={tenant.organizationId} />
    </main>;
  }
  const configured = billingConfigured();
  const canManage = tenant.organizationRole === 'owner';
  const hasSubscription = Boolean(entitlement.providerSubscriptionId && !subscriptionEnded(entitlement.status));
  const lifecycle = billingStatus(entitlement);
  const subscriptionReady = hasSubscription && subscriptionHasAccess(entitlement.status);
  const checkoutPending = query.checkout === 'complete' && !subscriptionReady;
  const complimentary = entitlement.plan.id !== 'free' && !entitlement.providerSubscriptionId;
  const readsDetails = canManage && configured && hasSubscription;
  const details = readsDetails ? await currentBillingDetails(entitlement, tenant.organizationGroupId).catch(error => {
    console.error('Billing details could not be loaded:', error instanceof Error ? error.message : 'unknown error');
    return null;
  }) : null;
  const detailsUnavailable = readsDetails && !details;
  const subscriptionInterval = details?.interval;
  const interval: BillingInterval = query.billing === 'annual' ? 'annual' : query.billing === 'monthly' ? 'monthly' : subscriptionInterval ?? 'monthly';
  const intent = query.intent && Object.hasOwn(PLAN_LIMIT_TITLES, query.intent) ? query.intent as PlanLimitKind : undefined;
  const requestedPlan = (['pro', 'growth', 'business', 'enterprise'] as const).find(id => id === parsePlanId(query.plan))
    ?? (intent ? recommendUpgradePlan(entitlement.plan.id) : undefined);
  const showPlans = Boolean(intent || requestedPlan || query.view === 'plans' || query.billing === 'annual' || query.billing === 'monthly');
  const queryPath = (billing: BillingInterval) => '/dashboard/billing?' + new URLSearchParams({ billing, projectId: tenant.organizationId, view: 'plans', ...(requestedPlan ? { plan: requestedPlan } : {}), ...(intent ? { intent } : {}) });
  const canManageOrganization = ['owner', 'admin'].includes(tenant.organizationRole);
  const resumeSetup = !tenant.onboardingCompletedAt && canManageOrganization
    && (query.checkout === 'complete' || query.checkout === 'canceled' || Boolean(requestedPlan));
  const projectUsage = canManageOrganization ? (await listOrganizationProjects(tenant.userId, tenant.organizationGroupId)).filter(project => !project.archivedAt) : undefined;
  const changeHold = hasSubscription ? planChangeHold(entitlement.status, Boolean(details?.scheduled)) : null;
  const actions: Record<BillingInterval, Partial<Record<PaidPlanId, React.ReactNode>>> = { monthly: {}, annual: {} };
  const notes: Record<BillingInterval, Partial<Record<PaidPlanId, React.ReactNode>>> = { monthly: {}, annual: {} };
  const checkout = { monthly: false, annual: false };
  const primaryPlan = requestedPlan ?? 'growth';
  for (const optionInterval of ['monthly', 'annual'] as const) {
    for (const id of PAID_PLAN_IDS) {
      const selected = entitlement.plan.id === id && (!hasSubscription || !subscriptionInterval || optionInterval === subscriptionInterval);
      const scheduled = details?.scheduled?.planId === id && details.scheduled.interval === optionInterval;
      const ready = billingPlanConfigured(id, optionInterval);
      const className = 'pricing-action' + (primaryPlan === id ? ' pricing-action-primary' : '');
      const changeLabel = planChangeLabel(entitlement.plan.id, id, optionInterval);
      const analytics: UpgradeClickedEvent | undefined = isPlanUpgrade(entitlement.plan.id, id) ? { event: 'upgrade_clicked', limit_kind: intent, target_plan: id, source: 'billing_page', interval: optionInterval, action: hasSubscription ? 'change_plan' : 'checkout' } : undefined;
      if (scheduled) actions[optionInterval][id] = <span className="pricing-action pricing-action-current">Change scheduled</span>;
      else if (selected) actions[optionInterval][id] = <span className="pricing-action pricing-action-current">{detailsUnavailable ? 'Billing cycle unknown' : 'Current plan'}</span>;
      else if (!canManage) actions[optionInterval][id] = <span className="pricing-action pricing-action-current">Owner approval needed</span>;
      else if (changeHold) actions[optionInterval][id] = <span className="pricing-action pricing-action-current">Unavailable for now</span>;
      else if (hasSubscription && ready) actions[optionInterval][id] = <BillingForm action={changeProjectSubscriptionForm.bind(null, tenant.organizationId, id, optionInterval)} label={changeLabel} pendingLabel="Opening plan change…" className={className} analytics={analytics} />;
      else if (!hasSubscription && ready && !checkoutPending) {
        checkout[optionInterval] = true;
        actions[optionInterval][id] = <BillingForm action={startProjectSubscriptionForm.bind(null, tenant.organizationId, id, optionInterval)} label={complimentary ? changeLabel : requestedPlan === id ? `Continue with ${PLANS[id].name}` : `Subscribe to ${PLANS[id].name}`} pendingLabel="Opening checkout…" className={className} analytics={analytics} />;
      } else actions[optionInterval][id] = <span className="pricing-action pricing-action-current">{checkoutPending ? 'Confirming your plan…' : 'Checkout unavailable'}</span>;
      notes[optionInterval][id] = scheduled ? `Starts ${formatDate(details!.scheduled!.startsAt)}` : selected ? complimentary ? 'Complimentary access' : subscriptionInterval ? `Billed ${subscriptionInterval === 'annual' ? 'yearly' : 'monthly'}` : 'Your current plan'
        : !canManage ? 'Your organization owner can change plans.' : changeHold ? changeHold : hasSubscription ? 'Review the price and effective date in Stripe.' : complimentary ? 'Review the price in Stripe before subscribing.' : null;
    }
  }
  let freeAction: React.ReactNode;
  if (canManage && entitlement.plan.id !== 'free') {
    if (hasSubscription && configured) freeAction = entitlement.cancelAtPeriodEnd || entitlement.cancelAt
      ? <span className="pricing-action pricing-action-current">Cancellation scheduled</span>
      : <BillingForm action={changeProjectSubscriptionForm.bind(null, tenant.organizationId, 'free', interval)} label="Downgrade to Free" pendingLabel="Opening cancellation…" className="pricing-action" />;
    else if (complimentary && !entitlement.providerCustomerId) freeAction = <BillingForm action={changeProjectSubscriptionForm.bind(null, tenant.organizationId, 'free', interval)} label="Switch to Free" pendingLabel="Switching…" className="pricing-action" confirmation={{ title: 'Switch to Free?', description: 'Your complimentary access will end. Free includes changes on 2 active ad accounts, 1 editor and 30 days of audit history. Excess accounts lose agent access. Your campaigns keep running.', confirmLabel: 'Switch to Free' }} />;
  }
  const pricing = <div className="billing-plans" id="plans"><DashboardPricing checkout={checkout} key={`${tenant.organizationId}:${interval}`} currentPlanId={entitlement.plan.id} requestedPlan={requestedPlan} initialInterval={interval} billingLinks={{ monthly: queryPath('monthly'), annual: queryPath('annual') }} actions={actions} notes={notes} canManageBilling={canManage} freeAction={freeAction} intent={intent}
    context={intent ? <div className="paywall-context"><p><strong>{PLAN_LIMIT_TITLES[intent]}</strong>{requestedPlan && requestedPlan !== entitlement.plan.id ? ` · ${PLANS[requestedPlan].name} was selected for this request.` : ''}</p></div> : undefined} /></div>;
  return <main className="page plan-page settings-page">
    <DashboardPageHeader title="Plan & billing" action={<>
      {resumeSetup ? <Link className="button secondary" href="/onboarding?resume=1&return_to=%2Fdashboard">Continue setup</Link> : null}
      {showPlans ? <Link className="button secondary" href="/dashboard/billing#usage">Back to usage</Link>
        : <Link className="button secondary" href={queryPath(interval) + '#plans'}>Compare plans</Link>}
    </>} />
    <SelectionReturn projectId={tenant.organizationId} pending={checkoutPending} checkout={query.checkout} />
    {query.checkout === 'complete' || query.checkout === 'canceled' ? <CheckoutStatus status={query.checkout === 'canceled' ? 'canceled' : subscriptionReady ? 'ready' : 'pending'} planName={entitlement.plan.name} /> : null}
    <section className={showPlans ? "settings-section plan-summary" : "settings-section"} aria-labelledby="current-plan">
      {!showPlans && <div className="settings-section-head"><h2 id="current-plan">Current plan</h2></div>}
      <div className="settings-row">
        <div className="settings-row-copy">
          <div className="plan-current-line">{showPlans && <span id="current-plan">Current plan</span>}<strong>{entitlement.plan.name}</strong><span className={`status ${lifecycle.tone}`}>{complimentary ? 'Complimentary' : lifecycle.label}</span></div>
          {!showPlans && <p className="settings-note">Run reports and approve changes on {entitlement.plan.id === 'free' ? PLANS.free.maxActiveAccounts : entitlement.plan.maxActiveAccounts ?? 'unlimited'} active ad accounts with {entitlement.plan.maxMembers ?? 'unlimited'} {entitlement.plan.maxMembers === 1 ? 'editor' : 'editors'}. Includes {entitlement.plan.maxRetentionDays} days of audit history.{entitlement.plan.samlSso ? ' SAML single sign-on is included.' : null}</p>}
          {lifecycle.message ? <p className="settings-note" role="status">{lifecycle.message}</p> : hasSubscription && entitlement.currentPeriodEnd
            ? <p className="settings-note">{entitlement.status === 'trialing' ? 'Trial ends' : 'Current period ends'} {formatDate(entitlement.currentPeriodEnd)}.</p> : null}
        </div>
        {entitlement.providerCustomerId && canManage && configured ? <BillingForm action={openProjectBillingPortalForm.bind(null, tenant.organizationId)} label="Manage billing" pendingLabel="Opening billing…" className="button secondary" /> : null}
      </div>
    </section>
    {details?.scheduled ? <p className="inline-note" role="status">{details.scheduled.name}{details.scheduled.interval ? `, billed ${details.scheduled.interval === 'annual' ? 'yearly' : 'monthly'},` : ''} starts {formatDate(details.scheduled.startsAt)}. Your {entitlement.plan.name} access stays active until then. To choose a different plan, remove the scheduled change in Manage billing first.</p> : null}
    {detailsUnavailable ? <Notice tone="error">Your billing cycle and scheduled plan changes could not be loaded. Reload this page before you change your plan.</Notice> : null}
    {!canManage ? <p className="upgrade-owner-note">Only your organization owner can change plans. Share the plan details with them to request an upgrade.</p> : null}
    {showPlans ? pricing : null}
    <PlanUsage plan={entitlement.plan} usage={usage} organizationName={tenant.organizationGroupName} canManage={canManageOrganization} projectUsage={projectUsage} currentProjectId={tenant.organizationId} />
    {entitlement.plan.maxMembers !== null && usage.editingMembers > entitlement.plan.maxMembers ? <div className="callout plan-notice" role="status">Your organization has {usage.editingMembers} editing members and this plan includes {entitlement.plan.maxMembers}. Extra editors have read-only ad access. Set teammates to Viewer in Organization settings or upgrade to restore their editing access.</div> : null}
    {!configured ? <p className="inline-note">Online billing is currently unavailable. Contact support to change plans.</p> : null}
  </main>;
}
