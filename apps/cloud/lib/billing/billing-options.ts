import 'server-only';
import { billingConfigured, billingPlanConfigured } from './billing';
import { subscriptionEnded, type OrganizationEntitlement, type BillingInterval } from './plans';
import { trialEligible } from '@/lib/billing/plan-change';

export interface BillingOptions {
  managedAnnual?: boolean;
  hasSubscription: boolean;
  portalAvailable: boolean;
  trialEligible: boolean;
  available: Record<'operator' | 'premium' | 'agency', Record<BillingInterval, boolean>>;
}

export function upgradeBillingOptions(entitlement: OrganizationEntitlement): BillingOptions {
  const hasSubscription = Boolean(entitlement.providerSubscriptionId && !subscriptionEnded(entitlement.status));
  return {
    ...(entitlement.managedAnnual ? { managedAnnual: true } : {}),
    hasSubscription,
    portalAvailable: !entitlement.managedAnnual && hasSubscription && Boolean(entitlement.providerCustomerId) && billingConfigured(),
    trialEligible: trialEligible(entitlement.plan.id, entitlement.providerSubscriptionId),
    available: {
      operator: { monthly: billingPlanConfigured('operator', 'monthly'), annual: billingPlanConfigured('operator', 'annual') },
      premium: { monthly: billingPlanConfigured('premium', 'monthly'), annual: billingPlanConfigured('premium', 'annual') },
      agency: { monthly: billingPlanConfigured('agency', 'monthly'), annual: billingPlanConfigured('agency', 'annual') },
    },
  };
}
