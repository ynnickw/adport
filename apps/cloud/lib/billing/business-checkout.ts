import type Stripe from 'stripe';

type Customer = Pick<Stripe.Customer, 'address' | 'tax_exempt' | 'tax_ids' | 'invoice_settings'>;

export function vatReview(customer: Customer) {
  const ids = customer.tax_ids?.data.filter(id => id.type === 'eu_vat') ?? [];
  const reverse = customer.tax_exempt === 'reverse';
  if (customer.tax_ids?.has_more || ids.length > 1) return 'multiple tax IDs';
  const vat = ids[0];
  if (!vat) return reverse ? 'missing EU VAT ID' : null;
  const country = vat.value.slice(0, 2).toUpperCase();
  if (!customer.address?.country || customer.address.country !== (country === 'EL' ? 'GR' : country)) return 'billing country mismatch';
  if (vat.verification?.status !== 'verified') return vat.verification?.status ?? 'unverified';
  if (country === 'DE') return reverse ? 'domestic reverse charge' : null;
  if (!reverse) return 'verified EU business awaiting tax review';
  if (!/reverse charge|Steuerschuldnerschaft des Leistungsempfängers/i.test(customer.invoice_settings.footer ?? '')) return 'missing reverse charge footer';
  return null;
}

export async function businessCheckout(stripe: Stripe, customerId: string) {
  const [customer, seller] = await Promise.all([
    stripe.customers.retrieve(customerId, { expand: ['tax_ids'] }),
    stripe.taxIds.list({ limit: 100 }),
  ]);
  if (customer.deleted) throw new Error('Billing customer no longer exists.');
  const ids = seller.data.filter(id => id.type === 'eu_vat' && id.value.startsWith('DE'));
  if (seller.has_more || ids.length > 1 || (customer.livemode && !ids.length)) throw new Error('Check the Stripe account VAT ID before checkout.');
  // Stripe hides tax ID collection for existing IDs. Preserve the reviewed
  // invoice identity even if an employee pays using a different card address.
  const reviewed = customer.tax_exempt === 'reverse';
  if (reviewed && (vatReview(customer) || !customer.name || !customer.address?.line1 || !ids.length)) {
    throw new Error('Contact support to verify your business billing details before checkout.');
  }
  const fields: Stripe.Checkout.SessionCreateParams = reviewed ? {} : {
    name_collection: { business: { enabled: true, optional: true } },
    tax_id_collection: { enabled: true },
    customer_update: { address: 'auto', name: 'auto' },
  };
  return { fields, invoice: ids.length ? { invoice_settings: { account_tax_ids: ids.map(id => id.id) } } : {} };
}
