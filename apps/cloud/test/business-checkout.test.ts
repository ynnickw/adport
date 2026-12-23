import { describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { businessCheckout, vatReview } from '@/lib/billing/business-checkout';

function buyer(status = 'verified', country = 'PL', prefix = 'PL') {
  return {
    id: 'cus_test', name: 'Test business', livemode: true, address: { country, line1: 'Test street', city: 'Warsaw', postal_code: '00-001' },
    tax_exempt: 'reverse', invoice_settings: { footer: 'Reverse charge' },
    tax_ids: { data: [{ type: 'eu_vat', value: prefix + '0000000000', verification: { status } }] },
  } as Stripe.Customer;
}
function client(customer: Stripe.Customer, seller = true) {
  return {
    customers: { retrieve: vi.fn().mockResolvedValue(customer) },
    taxIds: { list: vi.fn().mockResolvedValue({ data: seller ? [{ type: 'eu_vat', value: 'DE123456789', id: 'txi_de' }] : [] }) },
  } as unknown as Stripe;
}
describe('company billing', () => {
  it('collects optional business details and persists them on existing customers', async () => {
    const customer = buyer();
    customer.tax_exempt = 'none';
    customer.tax_ids = undefined;
    expect(vatReview(customer)).toBeNull();
    expect(await businessCheckout(client(customer), 'cus_test')).toEqual({
      fields: { automatic_tax: { enabled: true }, tax_id_collection: { enabled: true }, name_collection: { business: { enabled: true, optional: true } },
        customer_update: { address: 'auto', name: 'auto' } },
      invoice: { invoice_settings: { account_tax_ids: ['txi_de'] } },
    });
  });
  it.each([{}, { verified_name: '---', verified_address: '---' },
    { verified_name: 'Owner', verified_address: 'Example 8 M1' }])('accepts a verified ID regardless of registry identity %j', async registry => {
    const customer = buyer();
    customer.tax_exempt = 'none';
    customer.invoice_settings.footer = 'Existing terms';
    const vat = customer.tax_ids!.data[0]!;
    Object.assign(vat.verification!, registry);
    const stripe = client(customer);
    expect(vatReview(customer, true)).toBeNull();
    await expect(businessCheckout(stripe, 'cus_test')).resolves.toMatchObject({ fields: { automatic_tax: { enabled: true } } });
  });
  it.each(['pending', 'unavailable', 'unverified'])('still flags %s IDs after automatic checkout', status => {
    const customer = buyer(status);
    customer.tax_exempt = 'none';
    expect(vatReview(customer, true)).toBe(status);
  });
  it('requires complete invoice details before applying reverse charge', async () => {
    const customer = buyer();
    customer.tax_exempt = 'none';
    customer.name = null;
    await expect(businessCheckout(client(customer), 'cus_test')).rejects.toThrow(/business name/);
  });
  it('does not apply reverse charge to a German buyer', async () => {
    const customer = buyer('verified', 'DE', 'DE');
    customer.tax_exempt = 'none';
    customer.invoice_settings.footer = null;
    await expect(businessCheckout(client(customer), 'cus_test')).resolves.toMatchObject({ fields: { automatic_tax: { enabled: true } } });
  });
  it('preserves approved details and explicitly includes the seller ID', async () => {
    expect(await businessCheckout(client(buyer()), 'cus_test')).toEqual({
      fields: { automatic_tax: { enabled: false } }, invoice: { invoice_settings: { account_tax_ids: ['txi_de'] } },
    });
    await expect(businessCheckout(client(buyer(), false), 'cus_test')).rejects.toThrow(/account VAT/);
  });
  it.each(['pending', 'unverified', 'unavailable'])('blocks stale reverse charge while %s', async status => {
    expect(vatReview(buyer(status))).toBe(status);
    await expect(businessCheckout(client(buyer(status)), 'cus_test')).rejects.toThrow(/pending|verify/);
  });
  it('flags country mismatches, domestic reverse charge and missing wording', () => {
    expect(vatReview(buyer('verified', 'FR'))).toMatch(/mismatch/);
    expect(vatReview(buyer('verified', 'DE', 'DE'))).toMatch(/domestic/);
    expect(vatReview(buyer('verified', 'GR', 'EL'))).toBeNull();
    const customer = buyer();
    customer.invoice_settings.footer = null;
    expect(vatReview(customer)).toMatch(/footer/);
    customer.tax_exempt = 'none';
    expect(vatReview(customer)).toMatch(/missing reverse/);
  });
});
