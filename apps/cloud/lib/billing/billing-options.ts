import 'server-only';
import { billingConfigured, billingPlanConfigured } from './billing';
import { subscriptionEnded, type OrganizationEntitlement, type BillingInterval } from './plans';

export interface BillingOptions {
  managedAnnual?: boolean;
  hasSubscription: boolean;
  portalAvailable: boolean;
  available: Record<'pro' | 'growth' | 'business', Record<BillingInterval, boolean>>;
}

export function upgradeBillingOptions(entitlement: OrganizationEntitlement): BillingOptions {
  const hasSubscription = Boolean(entitlement.providerSubscriptionId && !subscriptionEnded(entitlement.status));
  return {
    ...(entitlement.managedAnnual ? { managedAnnual: true } : {}),
    hasSubscription,
    portalAvailable: !entitlement.managedAnnual && hasSubscription && Boolean(entitlement.providerCustomerId) && billingConfigured(),
    available: {
      pro: { monthly: billingPlanConfigured('pro', 'monthly'), annual: billingPlanConfigured('pro', 'annual') },
      growth: { monthly: billingPlanConfigured('growth', 'monthly'), annual: billingPlanConfigured('growth', 'annual') },
      business: { monthly: billingPlanConfigured('business', 'monthly'), annual: billingPlanConfigured('business', 'annual') },
    },
  };
}
