import type Stripe from 'stripe';

const euVatId = /^(AT|BE|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK)[A-Z0-9]{2,14}$/;

type Customer = Pick<Stripe.Customer, 'address' | 'tax_exempt' | 'tax_ids' | 'invoice_settings'>;

export function vatReview(customer: Customer) {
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
  if (!reverse) return 'missing reverse charge';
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
  if (!euVatId.test(value)) {
    throw new VatHold('Enter an EU VAT ID including its country prefix.');
  }
  const country = value.startsWith('EL') ? 'GR' : value.slice(0, 2);
  return { value, name: field('company'), address: { country, line1: field('street'), city: field('city'), postal_code: field('postal', 20) } };
}

type Details = ReturnType<typeof vatDetails>;
const footer = 'Steuerschuldnerschaft des Leistungsempfängers (Reverse charge) – Art. 196, Directive 2006/112/EC.';
const mismatch = 'Your billing details do not match the VAT registration. Check the legal name and registered address.';
const pending = () => new VatHold('VAT verification is pending. Please try again shortly.', 'pending');

function normalize(text: string) {
  return text.normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// Registry addresses may list the postal code and city before the street.
// Keep street numbers and unit identifiers in order within each component.
function matchesRegistration(details: NonNullable<Details>, vat: Stripe.TaxId) {
  const name = normalize(vat.verification?.verified_name ?? '');
  const address = normalize(vat.verification?.verified_address ?? '');
  if (!name || !address || name !== normalize(details.name)) return false;
  const parts = [details.address.line1, details.address.postal_code, details.address.city].map(normalize);
  if (parts.some(part => !part)) return false;
  return parts.some((first, index) => {
    const rest = parts.filter((_, i) => i !== index);
    return [rest, rest.slice().reverse()].some(order => [first, ...order].join(' ') === address);
  });
}

async function applyReverseCharge(stripe: Stripe, customer: Stripe.Customer, vat: Stripe.TaxId, details?: Details) {
  const address = customer.address;
  const company = details ?? {
    value: vat.value, name: customer.name ?? '',
    address: { country: address?.country ?? '', line1: [address?.line1, address?.line2].filter(Boolean).join(' '),
      city: address?.city ?? '', postal_code: address?.postal_code ?? '' },
  };
  if (!vat.verification?.verified_name || !vat.verification.verified_address) {
    throw new VatHold('The VAT registry did not return a business name and address. Contact support for help with this VAT ID.');
  }
  if (!matchesRegistration(company, vat)) throw new VatHold(mismatch);
  const existing = customer.invoice_settings.footer;
  const updated = await stripe.customers.update(customer.id, {
    ...(details ? { name: company.name, address: { ...company.address, line2: '' } } : {}),
    tax_exempt: 'reverse',
    invoice_settings: { footer: existing?.includes(footer) ? existing : [existing, footer].filter(Boolean).join('\n') },
    expand: ['tax_ids'],
  });
  if (updated.tax_exempt !== 'reverse' || vatReview(updated) || !updated.tax_ids?.data.some(id => id.id === vat.id && id.value === vat.value)) {
    throw new VatHold('Could not confirm VAT settings. Please try again.');
  }
}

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
    throw pending();
  }
  const reason = vatReview(customer);
  if (details && vat?.value !== details.value) throw new VatHold('This billing account has a different VAT ID. Contact support to change it.');
  if (reason === 'pending' || reason === 'unavailable') throw pending();
  if (reason === 'unverified') throw new VatHold('The VAT registry could not verify this ID. Check the number or contact support.');
  if (vat && reason === 'missing reverse charge' && customer.tax_exempt === 'none' && ids.length) {
    await applyReverseCharge(stripe, customer, vat, details);
  } else {
    if (details && (customer.name !== details.name ||
      Object.entries(details.address).some(([key, value]) => customer.address?.[key as keyof Stripe.Address] !== value))) {
      throw new VatHold(mismatch);
    }
    if (reason || (vat && (!customer.name || !customer.address?.line1 || !customer.address.city || !customer.address.postal_code || !ids.length))) {
      throw new VatHold('Unable to confirm your billing details. Check your VAT ID or contact support.');
    }
  }
  // A payable session must never collect an unverified VAT ID or overwrite
  // the reviewed invoice identity with a cardholder's address.
  const fields: Stripe.Checkout.SessionCreateParams = vat ? {} : {
    name_collection: { business: { enabled: true, optional: true } },
    customer_update: { address: 'auto', name: 'auto' },
  };
  return { fields, invoice: ids.length ? { invoice_settings: { account_tax_ids: ids.map(id => id.id) } } : {} };
}
