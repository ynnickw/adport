'use server';

import { captureProductEvent } from '@/lib/product-analytics/product-analytics';
import { redirect } from 'next/navigation';
import { sessionPrincipal } from '@/lib/auth/principal';
import { stripeClient } from '@/lib/billing/billing';
import { VatHold } from '@/lib/billing/business-checkout';
import { planChangeHold } from '@/lib/billing/billing-status';
import { subscriptionCheckoutUrl } from '@/lib/billing/billing-checkout';
import { parsePlanId } from '@/lib/billing/plan-ids';
import { getOrganizationEntitlement, type BillingInterval, type PlanId } from '@/lib/billing/plans';
import { env } from '@/lib/env';
import { isSelfManaged } from '@/lib/deployment';
import { requireOrganizationAdmin } from '@/lib/organizations/workspaces';
import { currentBillingDetails, endComplimentaryPlan, PlanChangeHold, subscriptionPlanChangeUrl } from '@/lib/billing/billing-plan-changes';
import { revalidatePath } from 'next/cache';

function requireOwner(role: string | undefined): void {
  if (role !== 'owner') throw new Error('Only the workspace owner can manage billing.');
}

async function requireBillingOwner(projectId?: string) {
  if (isSelfManaged()) throw new Error('Self-managed billing is administered by the instance operator.');
  const principal = await sessionPrincipal(projectId);
  requireOwner(principal.role);
  const entitlement = await getOrganizationEntitlement(principal.organizationId);
  const { billingOrganizationId } = entitlement;
  if (!billingOrganizationId) throw new Error('Billing organization not found.');
  const organization = await requireOrganizationAdmin(principal.userId!, billingOrganizationId);
  requireOwner(organization.role);
  if (entitlement.managedAnnual) throw new Error('Annual contracts are managed by Adport.');
  return { principal, entitlement, billingOrganizationId };
}

export interface BillingActionState { error?: string; }

function logFailure(action: string, error: unknown): void {
  console.error(`${action} failed:`, error instanceof Error ? error.message : 'unknown error');
}

export interface ProjectBilling { interval: BillingInterval | null; hold: string | null; }

export async function currentProjectBilling(projectId: string | undefined): Promise<ProjectBilling> {
  const { entitlement, billingOrganizationId } = await requireBillingOwner(projectId);
  const details = await currentBillingDetails(entitlement, billingOrganizationId).catch(error => {
    logFailure('Billing details', error);
    return null;
  });
  return { interval: details?.interval ?? null, hold: planChangeHold(entitlement.status, Boolean(details?.scheduled)) };
}

export async function changeProjectSubscriptionForm(projectId: string | undefined, plan: PlanId, interval: BillingInterval, _state: BillingActionState, form: FormData): Promise<BillingActionState> {
  let url: string;
  try {
    plan = parsePlanId(plan) ?? plan;
    if (!['free', 'pro', 'growth', 'business'].includes(plan) || !['monthly', 'annual'].includes(interval)) throw new Error('Invalid billing option.');
    const { principal, entitlement, billingOrganizationId } = await requireBillingOwner(projectId);
    if (plan === 'free' && !entitlement.providerSubscriptionId && !entitlement.providerCustomerId) {
      await endComplimentaryPlan(billingOrganizationId, principal.userId!);
      revalidatePath('/dashboard', 'layout');
      return {};
    }
    url = await subscriptionPlanChangeUrl(entitlement, billingOrganizationId, plan as 'free' | 'pro' | 'growth' | 'business', interval, form.get('return_to_selection') === '1');
  } catch (error) {
    logFailure('Plan change', error);
    return { error: error instanceof PlanChangeHold ? error.message : 'Your plan change could not be opened. Refresh billing and try again, or contact support.' };
  }
  redirect(url);
}

async function checkoutUrl(plan: PlanId, interval: BillingInterval, projectId?: string): Promise<string> {
  plan = parsePlanId(plan) ?? plan;
  if (plan !== 'pro' && plan !== 'growth' && plan !== 'business') throw new Error('Choose Pro, Growth, or Business.');
  if (interval !== 'monthly' && interval !== 'annual') throw new Error('Choose monthly or annual billing.');
  const { principal, billingOrganizationId } = await requireBillingOwner(projectId);
  const url = await subscriptionCheckoutUrl(billingOrganizationId, principal.userId!, plan, interval);
  captureProductEvent(principal, { event: 'checkout_started', target_plan: plan, interval });
  return url;
}

export async function startProjectSubscriptionForm(projectId: string | undefined, plan: PlanId, interval: BillingInterval, _state: BillingActionState, _form: FormData): Promise<BillingActionState> {
  let url: string;
  try { url = await checkoutUrl(plan, interval, projectId); }
  catch (error) {
    if (error instanceof VatHold) return { error: error.message };
    logFailure('Checkout', error);
    return { error: 'Checkout could not be opened. Please try again or contact support.' };
  }
  redirect(url);
}

async function billingPortalUrl(projectId?: string): Promise<string> {
  const { entitlement } = await requireBillingOwner(projectId);
  if (!entitlement.providerCustomerId) throw new Error('No billing customer exists for this workspace.');
  const portal = await stripeClient().billingPortal.sessions.create({
    customer: entitlement.providerCustomerId,
    configuration: env().STRIPE_BILLING_PORTAL_CONFIGURATION_ID,
    return_url: new URL('/dashboard/billing', env().ADPORT_CLOUD_BASE_URL).toString(),
  });
  return portal.url;
}

export async function openProjectBillingPortalForm(projectId: string | undefined, _state: BillingActionState, _form: FormData): Promise<BillingActionState> {
  let url: string;
  try { url = await billingPortalUrl(projectId); }
  catch (error) {
    logFailure('Billing portal', error);
    return { error: 'Billing could not be opened. Please try again or contact support.' };
  }
  redirect(url);
}
