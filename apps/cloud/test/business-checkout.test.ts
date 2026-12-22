import { describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { businessCheckout, vatReview, vatDetails } from '@/lib/billing/business-checkout';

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
      fields: { name_collection: { business: { enabled: true, optional: true } },
        customer_update: { address: 'auto', name: 'auto' } },
      invoice: { invoice_settings: { account_tax_ids: ['txi_de'] } },
    });
  });
  it('blocks unverifiable identities and submits new IDs for verification', async () => {
    const customer = buyer();
    customer.tax_exempt = 'none';
    const stripe = client(customer);
    await expect(businessCheckout(stripe, 'cus_test')).rejects.toThrow(/registry/);
    customer.tax_ids = undefined;
    stripe.customers.update = vi.fn().mockResolvedValue(customer);
    stripe.customers.createTaxId = vi.fn().mockResolvedValue({});
    const form = new FormData();
    for (const [key, value] of Object.entries({ euBusiness: 'on', company: 'Studio', street: 'Test 1', city: 'Warsaw', postal: '00-001', vat: 'pl 0000000000' })) form.set(key, value);
    await expect(businessCheckout(stripe, 'cus_test', vatDetails(form))).rejects.toThrow(/pending/);
    expect(stripe.customers.createTaxId).toHaveBeenCalledWith('cus_test', { type: 'eu_vat', value: 'PL0000000000' });
    expect(stripe.customers.update).toHaveBeenCalledWith('cus_test', { name: 'Studio', address: { country: 'PL', line1: 'Test 1', city: 'Warsaw', postal_code: '00-001' } });
    form.set('vat', 'invalid');
    expect(() => vatDetails(form)).toThrow(/country prefix/);
  });
  it('sets reverse charge and preserves existing invoice text for a verified matching business', async () => {
    const customer = buyer();
    customer.tax_exempt = 'none';
    customer.invoice_settings.footer = 'Existing terms';
    const vat = customer.tax_ids!.data[0]!;
    Object.assign(vat.verification!, { verified_name: 'TEST BUSINESS', verified_address: 'WARSAW\nTEST STREET\n00-001' });
    const stripe = client(customer);
    stripe.customers.update = vi.fn().mockResolvedValue({ ...customer, tax_exempt: 'reverse', invoice_settings: { footer: 'Reverse charge' } });
    await expect(businessCheckout(stripe, 'cus_test')).resolves.toMatchObject({ fields: {} });
    expect(stripe.customers.update).toHaveBeenCalledWith('cus_test', {
      tax_exempt: 'reverse', invoice_settings: { footer: expect.stringMatching(/^Existing terms\nSteuerschuldnerschaft/) }, expand: ['tax_ids'],
    });
  });
  it.each([['Other company', 'Test street Warsaw 00-001'], ['Test business', 'Test street 2 Warsaw 00-001']])(
    'rejects mismatched registration %s / %s', async (name, address) => {
      const customer = buyer();
      customer.tax_exempt = 'none';
      Object.assign(customer.tax_ids!.data[0]!.verification!, { verified_name: name, verified_address: address });
      await expect(businessCheckout(client(customer), 'cus_test')).rejects.toThrow(/do not match/);
    });
  it('does not apply reverse charge to a German buyer', async () => {
    const customer = buyer('verified', 'DE', 'DE');
    customer.tax_exempt = 'none';
    customer.invoice_settings.footer = null;
    await expect(businessCheckout(client(customer), 'cus_test')).resolves.toMatchObject({ fields: {} });
  });
  it('preserves approved details and explicitly includes the seller ID', async () => {
    expect(await businessCheckout(client(buyer()), 'cus_test')).toEqual({
      fields: {}, invoice: { invoice_settings: { account_tax_ids: ['txi_de'] } },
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
