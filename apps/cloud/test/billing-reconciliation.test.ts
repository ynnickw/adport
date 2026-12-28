import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ sql: vi.fn(), subscriptions: vi.fn(), customer: vi.fn(), alert: vi.fn() }));
vi.mock('stripe', () => ({ default: class {
  subscriptions = { list: mocks.subscriptions };
  customers = { retrieve: mocks.customer };
} }));
vi.mock('@/lib/db', () => ({ db: () => Object.assign(mocks.sql, { begin: (run: (sql: unknown) => unknown) => run(mocks.sql) }) }));
vi.mock('@/lib/env', () => ({ env: () => ({ STRIPE_SECRET_KEY: 'sk_test_fixture' }) }));
vi.mock('@/lib/billing/alerts', () => ({ alertVatReview: mocks.alert }));
vi.mock('@/lib/product-analytics/product-analytics', () => ({ captureProductEvent: vi.fn() }));
import { processStripeEvent, reconcileBillingSubscriptions } from '@/lib/billing/billing';

let contract: object[];
beforeEach(() => {
  vi.resetAllMocks();
  contract = [];
  mocks.sql.mockImplementation(async (query: TemplateStringsArray) => {
    const text = query.join('?');
    if (text.includes('insert into private.billing_events')) return [{ eventId: 'evt' }];
    if (text.includes('from public.organization_groups')) return [{ defaultProjectId: 'project' }];
    if (text.includes('limit 50')) return [{ organizationId: 'company', providerCustomerId: 'cus_owned', status: 'active' }];
    if (text.includes('from private.annual_contracts')) return contract;
    if (text.includes('for update')) return [{ billingProvider: null, plan: 'free', status: 'active', providerCustomerId: 'cus_owned', providerSubscriptionId: null }];
    return [];
  });
  mocks.subscriptions.mockResolvedValue({ data: [], has_more: false });
  mocks.customer.mockResolvedValue({
    tax_exempt: 'none', address: { country: 'FR' }, invoice_settings: { footer: null },
    tax_ids: { data: [{ type: 'eu_vat', value: 'FR12345678901', verification: { status: 'verified' } }] },
  });
});

it('leaves an unpaid checkout alone without a failure or a VAT alert', async () => {
  expect(await reconcileBillingSubscriptions()).toEqual({ checked: 1, updated: 0, failed: 0 });
  contract = [{ customerId: 'cus_owned', priceId: 'price_annual', checkout: true, checkoutSession: null }];
  expect(await reconcileBillingSubscriptions()).toEqual({ checked: 1, updated: 0, failed: 0 });
  expect(mocks.alert).not.toHaveBeenCalled();
});

it('keeps an event retryable when Stripe does not list its subscription yet', async () => {
  const subscription = { id: 'sub_new', customer: 'cus_owned', metadata: { organizationId: 'company' } };
  await expect(processStripeEvent({ id: 'evt', type: 'customer.subscription.created', data: { object: subscription } } as never)).rejects.toThrow('not found');
});
