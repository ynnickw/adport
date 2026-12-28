import 'server-only';
import { storedPlanId } from './plan-ids';
import Stripe from 'stripe';
import type postgres from 'postgres';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { HttpError } from '@/lib/http';
import { currentStripeSubscription, lockBillingOrganization, organizationStripeSubscriptions, stripeClient, stripePriceId } from './billing';
import { getOrganizationEntitlement, subscriptionEnded, type BillingInterval, type PlanId } from './plans';
import { businessCheckout, VatHold } from './business-checkout';

type PaidPlan = Extract<PlanId, 'pro' | 'growth' | 'business'>;
interface CheckoutAttempt {
  id: string;
  plan: PaidPlan;
  interval: BillingInterval;
  parameters: Stripe.Checkout.SessionCreateParams;
  sessionId: string | null;
}

async function loadAttempt(sql: postgres.TransactionSql, organizationId: string) {
  const [attempt] = await sql<CheckoutAttempt[]>`
    select id, plan, interval, parameters, session_id from private.billing_checkout_attempts
    where organization_id = ${organizationId}
  `;
  return attempt;
}

async function sessionForAttempt(sql: postgres.TransactionSql, organizationId: string, attempt: CheckoutAttempt) {
  if (attempt.sessionId) return stripeClient().checkout.sessions.retrieve(attempt.sessionId);
  const session = await stripeClient().checkout.sessions.create(attempt.parameters, { idempotencyKey: `adport:checkout:${attempt.id}` });
  await sql`update private.billing_checkout_attempts set session_id = ${session.id} where organization_id = ${organizationId} and id = ${attempt.id}`;
  return session;
}

async function guardExistingSubscription(sql: postgres.TransactionSql, organizationId: string) {
  const defaultProjectId = await lockBillingOrganization(sql, organizationId);
  const entitlement = await getOrganizationEntitlement(defaultProjectId, sql);
  if (entitlement.managedAnnual) throw new Error('Annual contracts are managed by Adport.');
  if (entitlement.providerCustomerId) {
    const current = await currentStripeSubscription(entitlement.providerCustomerId, organizationId, entitlement.providerSubscriptionId);
    if (current && !subscriptionEnded(current.status)) throw new Error('Your Stripe subscription already exists. Refresh billing or open the billing portal.');
    if (entitlement.providerSubscriptionId && !current) throw new Error('The existing subscription could not be verified. Open the billing portal.');
  } else if (entitlement.providerSubscriptionId && !subscriptionEnded(entitlement.status)) {
    throw new Error('Manage the existing subscription in the billing portal.');
  }
  return entitlement;
}

async function expireOpenCheckouts(organizationId: string, customerId: string): Promise<void> {
  for await (const session of stripeClient().checkout.sessions.list({ status: 'open', limit: 100, customer: customerId })) {
    if (session.client_reference_id === organizationId || session.metadata?.organizationId === organizationId) {
      await stripeClient().checkout.sessions.expire(session.id);
    }
  }
}

/** Stops every further charge for an organization that is being deleted. Call with the organization locked. */
export async function endOrganizationBilling(sql: postgres.TransactionSql, organizationId: string): Promise<void> {
  const [billing] = await sql<Array<{ providerCustomerId: string | null; providerSubscriptionId: string | null }>>`
    select provider_customer_id, provider_subscription_id from public.organization_subscriptions where organization_id = ${organizationId}`;
  if (!billing?.providerCustomerId) return;
  try {
    // Close the checkouts first, so a payment that finishes now is already in the list of subscriptions.
    await expireOpenCheckouts(organizationId, billing.providerCustomerId);
    for (const subscription of await organizationStripeSubscriptions(billing.providerCustomerId, organizationId, billing.providerSubscriptionId)) {
      if (!subscriptionEnded(subscription.status)) await stripeClient().subscriptions.cancel(subscription.id);
    }
  } catch (error) {
    console.error('Stripe did not end the billing of organization', organizationId, error instanceof Error ? error.message : 'unknown error');
    throw new HttpError('Stripe did not confirm that your subscription ended, so nothing was deleted. Try again in a few minutes. If it fails again, contact support.', 502);
  }
}

export async function subscriptionCheckoutUrl(organizationId: string, userId: string, plan: PaidPlan, interval: BillingInterval): Promise<string> {
  // Allocate and commit the attempt before creating a payable session. If the
  // following transaction fails after Stripe responds, the same key survives.
  const prepared = await db().begin(async sql => {
    const entitlement = await guardExistingSubscription(sql, organizationId);
    const previous = await loadAttempt(sql, organizationId);
    let reusable: Stripe.Checkout.Session | undefined;
    if (previous) {
      const data = previous.parameters.subscription_data;
      const currentTerms = data?.metadata?.businessCheckout === '3';
      const expired = previous.parameters.expires_at && previous.parameters.expires_at <= Date.now() / 1000;
      // Never replay a pre-migration trial request just to find a lost session.
      if (previous.sessionId || (currentTerms && !expired)) {
        const session = await sessionForAttempt(sql, organizationId, previous).catch(async (error: unknown) => {
          // Stripe repeats a stored error for the same key, so this attempt can never open. The outcome of a
          // stored server error is unknown: a session that exists after all must not stay payable.
          if (previous.sessionId || !(error instanceof Stripe.errors.StripeInvalidRequestError || error instanceof Stripe.errors.StripeAPIError)) throw error;
          await expireOpenCheckouts(organizationId, previous.parameters.customer!);
          return undefined;
        });
        if (session?.status === 'complete') {
          const subscriptionId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
          const subscription = subscriptionId ? await stripeClient().subscriptions.retrieve(subscriptionId) : undefined;
          if (!subscription || !subscriptionEnded(subscription.status)) throw new Error('Checkout is already complete. Refresh billing while confirmation finishes.');
        }
        if (session?.status === 'open' && storedPlanId(previous.plan) === plan && previous.interval === interval
          && currentTerms && session.url) {
          reusable = session;
        } else if (session?.status === 'open') {
          // Stripe rejects expiration if payment completed meanwhile. In that case
          // the transaction fails instead of opening another payable session.
          await stripeClient().checkout.sessions.expire(session.id);
        }
      }
      if (!reusable) await sql`delete from private.billing_checkout_attempts where organization_id = ${organizationId}`;
    }
    let customerId = entitlement.providerCustomerId;
    if (!customerId) {
      const customer = await stripeClient().customers.create({ metadata: { organizationId } }, { idempotencyKey: `adport:billing-customer:${organizationId}` });
      customerId = customer.id;
      await sql`update public.organization_subscriptions set provider_customer_id = ${customerId} where organization_id = ${organizationId}`;
    }
    let business;
    try {
      business = await businessCheckout(stripeClient(), customerId);
    } catch (error) {
      if (!(error instanceof VatHold)) throw error;
      if (reusable) {
        await stripeClient().checkout.sessions.expire(reusable.id);
        await sql`delete from private.billing_checkout_attempts where organization_id = ${organizationId}`;
      }
      // Commit the Stripe customer binding even while verification is pending.
      return { hold: error };
    }
    if (reusable?.url) {
      if (previous?.parameters.automatic_tax?.enabled === business.fields.automatic_tax?.enabled
        && previous?.parameters.tax_id_collection?.enabled === business.fields.tax_id_collection?.enabled) return { url: reusable.url };
      await stripeClient().checkout.sessions.expire(reusable.id);
      await sql`delete from private.billing_checkout_attempts where organization_id = ${organizationId}`;
    }
    const baseUrl = env().ADPORT_CLOUD_BASE_URL;
    const parameters: Stripe.Checkout.SessionCreateParams = {
      mode: 'subscription', customer: customerId, client_reference_id: organizationId,
      // Expire before Stripe may prune the idempotency key after 24 hours.
      expires_at: Math.floor(Date.now() / 1000) + 23 * 60 * 60,
      line_items: [{ price: stripePriceId(plan, interval), quantity: 1 }],
      billing_address_collection: 'required', allow_promotion_codes: true, ...business.fields,
      metadata: { organizationId, plan, interval },
      subscription_data: {
        ...business.invoice,
        metadata: { organizationId, plan, interval, analyticsActorUserId: userId, businessCheckout: '3' },
      },
      success_url: new URL('/dashboard/billing?checkout=complete', baseUrl).toString(),
      cancel_url: new URL('/dashboard/billing?' + new URLSearchParams({ checkout: 'canceled', plan, billing: interval, compare: '1' }), baseUrl).toString(),
    };
    const [attempt] = await sql<Array<{ id: string }>>`
      insert into private.billing_checkout_attempts (organization_id, plan, interval, parameters)
      values (${organizationId}, ${plan}, ${interval}, ${sql.json(parameters as never)}) returning id
    `;
    if (!attempt) throw new Error('Checkout attempt could not be saved.');
    return { attemptId: attempt.id };
  });
  if (prepared.hold) throw prepared.hold;
  if (prepared.url) return prepared.url;
  return db().begin(async sql => {
    await guardExistingSubscription(sql, organizationId);
    const attempt = await loadAttempt(sql, organizationId);
    if (!attempt || attempt.id !== prepared.attemptId) throw new Error('Your checkout selection changed. Please try again.');
    const session = await sessionForAttempt(sql, organizationId, attempt);
    if (session.status !== 'open' || !session.url) throw new Error('Checkout is already complete or expired. Refresh billing and try again.');
    return session.url;
  });
}
