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

export class VatHold extends Error {
  readonly reason?: string;
  constructor(message: string, reason?: string) { super(message); this.reason = reason; }
}

export function vatDetails(form: FormData) {
  if (!form.has('euBusiness')) return;
  function field(key: string, max = 120) {
    const value = form.get(key);
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value)) {
      throw new VatHold('Enter your registered business name, full address and EU VAT ID.');
    }
    return value.trim();
  }
  const value = field('vat', 32).toUpperCase().replace(/[ .-]/g, '');
  if (!/^(AT|BE|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK)[A-Z0-9]{2,14}$/.test(value)) {
    throw new VatHold('Enter an EU VAT ID including its country prefix.');
  }
  const country = value.startsWith('EL') ? 'GR' : value.slice(0, 2);
  return { value, name: field('company'), address: { country, line1: field('street'), city: field('city'), postal_code: field('postal', 20) } };
}

type Details = ReturnType<typeof vatDetails>;
const reviewMessage = 'Your billing details need review before payment. Contact support at yannick@adport.dev.';

export async function businessCheckout(stripe: Stripe, customerId: string, details?: Details) {
  const [customer, seller] = await Promise.all([
    stripe.customers.retrieve(customerId, { expand: ['tax_ids'] }),
    stripe.taxIds.list({ limit: 100 }),
  ]);
  if (customer.deleted) throw new Error('Billing customer no longer exists.');
  const ids = seller.data.filter(id => id.type === 'eu_vat' && id.value.startsWith('DE'));
  if (seller.has_more || ids.length > 1 || (customer.livemode && !ids.length)) throw new Error('Check the Stripe account VAT ID before checkout.');
  const vat = customer.tax_ids?.data.find(id => id.type === 'eu_vat');
  if (details && !vat && !customer.tax_ids?.has_more && customer.tax_exempt === 'none') {
    // Save the identity first. Never replace a previously reviewed tax ID.
    await stripe.customers.update(customerId, { name: details.name, address: details.address });
    try {
      await stripe.customers.createTaxId(customerId, { type: 'eu_vat', value: details.value });
    } catch (error) {
      if ((error as Stripe.errors.StripeError)?.code === 'tax_id_invalid') throw new VatHold('Check the VAT ID and country prefix, then try again.');
      throw error;
    }
    throw new VatHold('VAT details saved. Verification is pending. Try again shortly before paying.', 'new EU VAT submission');
  }
  if (details && (vat?.value !== details.value || customer.name !== details.name ||
    Object.entries(details.address).some(([key, value]) => customer.address?.[key as keyof Stripe.Address] !== value))) {
    throw new VatHold(reviewMessage, 'billing identity changed');
  }
  const reason = vatReview(customer);
  if (reason === 'pending') throw new VatHold('VAT verification is pending. Try again shortly before paying.', reason);
  if (reason || (vat && (!customer.name || !customer.address?.line1 || !customer.address.city || !customer.address.postal_code || !ids.length))) {
    throw new VatHold(reviewMessage, reason ?? 'incomplete billing details');
  }
  // A payable session must never collect an unverified VAT ID or overwrite
  // the reviewed invoice identity with a cardholder's address.
  const fields: Stripe.Checkout.SessionCreateParams = vat ? {} : {
    name_collection: { business: { enabled: true, optional: true } },
    customer_update: { address: 'auto', name: 'auto' },
  };
  return { fields, invoice: ids.length ? { invoice_settings: { account_tax_ids: ids.map(id => id.id) } } : {} };
}
