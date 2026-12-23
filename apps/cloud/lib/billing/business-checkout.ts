import type Stripe from 'stripe';

const euVatId = /^(AT|BE|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK)[A-Z0-9]{2,14}$/;

type Customer = Pick<Stripe.Customer, 'address' | 'tax_exempt' | 'tax_ids' | 'invoice_settings'>;

export function vatReview(customer: Customer, automaticTax = false) {
  const ids = customer.tax_ids?.data.filter(id => id.type === 'eu_vat') ?? [];
  const reverse = customer.tax_exempt === 'reverse';
  if (customer.tax_ids?.has_more || ids.length > 1) return 'multiple tax IDs';
  const vat = ids[0];
  if (!vat) return reverse ? 'missing EU VAT ID' : null;
  if (!euVatId.test(vat.value)) return 'unsupported VAT prefix';
  const country = vat.value.slice(0, 2).toUpperCase();
  if (!customer.address?.country || customer.address.country !== (country === 'EL' ? 'GR' : country)) return 'billing country mismatch';
  if (vat.verification?.status !== 'verified') return vat.verification?.status ?? 'unverified';
  if (country === 'DE') return reverse ? 'domestic reverse charge' : null;
  // Stripe Tax writes the reverse-charge note on the invoice, not the customer.
  if (automaticTax && !reverse) return null;
  if (!reverse) return 'missing reverse charge';
  if (!/reverse charge|Steuerschuldnerschaft des Leistungsempfängers/i.test(customer.invoice_settings.footer ?? '')) return 'missing reverse charge footer';
  return null;
}

export class VatHold extends Error {}

export async function businessCheckout(stripe: Stripe, customerId: string) {
  const [customer, seller] = await Promise.all([
    stripe.customers.retrieve(customerId, { expand: ['tax_ids'] }),
    stripe.taxIds.list({ limit: 100 }),
  ]);
  if (customer.deleted) throw new Error('Billing customer no longer exists.');
  const ids = seller.data.filter(id => id.type === 'eu_vat' && id.value.startsWith('DE'));
  if (seller.has_more || ids.length > 1 || (customer.livemode && !ids.length)) throw new Error('Check the Stripe account VAT ID before checkout.');
  const vat = customer.tax_ids?.data.find(id => id.type === 'eu_vat');
  // Preserve already prepared manual reverse-charge customers and their invoice footer.
  const automaticTax = customer.tax_exempt !== 'reverse';
  const reason = vatReview(customer, automaticTax);
  if (reason === 'pending' || reason === 'unavailable') throw new VatHold('VAT verification is pending. Please try again shortly.');
  if (reason === 'unverified') throw new VatHold('The VAT registry could not verify this ID. Please contact support.');
  if (reason) throw new VatHold('Unable to confirm your VAT settings. Please contact support.');
  if (vat && (!customer.name || !customer.address?.line1 || !customer.address.city || !customer.address.postal_code || !ids.length)) {
    throw new VatHold('Please update your business name and full billing address in the billing portal or contact support.');
  }
  const fields: Stripe.Checkout.SessionCreateParams = {
    automatic_tax: { enabled: automaticTax },
  };
  // Stripe hides tax ID collection for customers who already have a saved ID.
  if (!vat) {
    fields.tax_id_collection = { enabled: true };
    fields.name_collection = { business: { enabled: true, optional: true } };
    fields.customer_update = { address: 'auto', name: 'auto' };
  }
  return { fields, invoice: ids.length ? { invoice_settings: { account_tax_ids: ids.map(id => id.id) } } : {} };
}
