import 'server-only';
import { createHash } from 'node:crypto';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { businessCheckout } from './business-checkout';
import { lockBillingOrganization, stripeClient } from './billing';

export async function annualCheckout(token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const digest = createHash('sha256').update(token).digest('hex');
  return db().begin(async sql => {
    const [target] = await sql<Array<{ organizationId: string }>>`
      select organization_id from private.annual_contracts where checkout_digest = ${digest} and checkout_until > now()`;
    if (!target) return null;
    const { organizationId } = target;
    await lockBillingOrganization(sql, organizationId);
    const [contract] = await sql<Array<{ customerId: string; priceId: string; checkoutSession: string | null }>>`
      select c.customer_id, c.price_id, c.checkout_session from private.annual_contracts c
      join public.organization_subscriptions s on s.organization_id = c.organization_id
      where c.organization_id = ${organizationId} and c.checkout_digest = ${digest} and c.checkout_until > clock_timestamp()
        and s.provider_customer_id = c.customer_id and s.provider_subscription_id is null for update of c`;
    if (!contract) return null;
    const stripe = stripeClient();
    const { customerId, priceId, checkoutSession } = contract;
    if (checkoutSession) {
      const previous = await stripe.checkout.sessions.retrieve(checkoutSession);
      if (previous.customer !== customerId || previous.client_reference_id !== organizationId) return null;
      if (previous.status === 'open') return previous.url;
      if (previous.status !== 'expired') return null;
    }
    // Never open a second path to pay, including during webhook delivery.
    const subscriptions = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 1 });
    if (subscriptions.data.length) return null;
    const business = await businessCheckout(stripe, customerId);
    const metadata = { organizationId, plan: 'enterprise', interval: 'annual' };
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription', customer: customerId, client_reference_id: organizationId,
      line_items: [{ price: priceId, quantity: 1 }],
      allowed_payment_method_types: ['card'], adaptive_pricing: { enabled: false },
      billing_address_collection: 'required', ...business.fields,
      // Keep managed onboarding mandatory, but never overwrite an existing VAT identity.
      ...(business.fields.tax_id_collection && {
        name_collection: { business: { enabled: true, optional: false } },
        tax_id_collection: { enabled: true, required: 'if_supported' },
      }),
      custom_fields: [{ key: 'po', label: { type: 'custom', custom: 'Purchase order number' }, type: 'text', optional: true }],
      metadata, subscription_data: { ...business.invoice, metadata },
      success_url: new URL('/pay', env().ADPORT_CLOUD_BASE_URL).href + '#receipt={CHECKOUT_SESSION_ID}',
    }, { idempotencyKey: 'adport:annual:' + digest + ':' + (checkoutSession ?? 'first') });
    if (session.status !== 'open' || !session.url) return null;
    await sql`update private.annual_contracts set checkout_session = ${session.id} where organization_id = ${organizationId}`;
    return session.url;
  });
}

export async function annualReceipt(id: string): Promise<string | null> {
  if (!/^cs_(live|test)_[a-zA-Z0-9]+$/.test(id)) return null;
  const [contract] = await db()<Array<{ customerId: string }>>`
    select customer_id from private.annual_contracts where checkout_session = ${id}`;
  if (!contract) return null;
  const session = await stripeClient().checkout.sessions.retrieve(id, { expand: ['invoice'] });
  const invoice = session.invoice;
  if (session.customer !== contract.customerId || session.payment_status !== 'paid'
    || !invoice || typeof invoice === 'string' || invoice.customer !== contract.customerId) return null;
  return invoice.hosted_invoice_url ?? null;
}
