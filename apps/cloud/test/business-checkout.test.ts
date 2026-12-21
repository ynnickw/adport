import { describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { businessCheckout, vatReview } from '@/lib/billing/business-checkout';

function buyer(status = 'verified', country = 'PL', prefix = 'PL') {
  return {
    name: 'Test business', livemode: true, address: { country, line1: 'Test street' },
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
      fields: { tax_id_collection: { enabled: true }, name_collection: { business: { enabled: true, optional: true } },
        customer_update: { address: 'auto', name: 'auto' } },
      invoice: { invoice_settings: { account_tax_ids: ['txi_de'] } },
    });
  });
  it('preserves approved details and explicitly includes the seller ID', async () => {
    expect(await businessCheckout(client(buyer()), 'cus_test')).toEqual({
      fields: {}, invoice: { invoice_settings: { account_tax_ids: ['txi_de'] } },
    });
    await expect(businessCheckout(client(buyer(), false), 'cus_test')).rejects.toThrow(/account VAT/);
  });
  it.each(['pending', 'unverified', 'unavailable'])('blocks stale reverse charge while %s', async status => {
    expect(vatReview(buyer(status))).toBe(status);
    await expect(businessCheckout(client(buyer(status)), 'cus_test')).rejects.toThrow(/verify/);
  });
  it('flags country mismatches, domestic reverse charge and missing wording', () => {
    expect(vatReview(buyer('verified', 'FR'))).toMatch(/mismatch/);
    expect(vatReview(buyer('verified', 'DE', 'DE'))).toMatch(/domestic/);
    expect(vatReview(buyer('verified', 'GR', 'EL'))).toBeNull();
    const customer = buyer();
    customer.invoice_settings.footer = null;
    expect(vatReview(customer)).toMatch(/footer/);
    customer.tax_exempt = 'none';
    expect(vatReview(customer)).toMatch(/awaiting/);
  });
});
