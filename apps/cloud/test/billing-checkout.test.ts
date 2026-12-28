import Stripe from 'stripe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PLANS } from '@/lib/billing/plans';

const mocks = vi.hoisted(() => ({ create: vi.fn(), expire: vi.fn(), open: vi.fn(), sql: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: () => ({ begin: (run: (sql: unknown) => unknown) => run(mocks.sql) }) }));
vi.mock('@/lib/env', () => ({ env: () => ({ ADPORT_CLOUD_BASE_URL: 'https://app.adport.test' }) }));
vi.mock('@/lib/billing/plans', async original => ({
  ...await original<typeof import('@/lib/billing/plans')>(),
  getOrganizationEntitlement: async () => ({ plan: PLANS.free, status: 'active', providerCustomerId: 'cus_owned', providerSubscriptionId: null }),
}));
vi.mock('@/lib/billing/business-checkout', async original => ({
  ...await original<typeof import('@/lib/billing/business-checkout')>(), businessCheckout: async () => ({ fields: {}, invoice: {} }),
}));
vi.mock('@/lib/billing/billing', () => ({
  lockBillingOrganization: async () => 'project', currentStripeSubscription: async () => undefined,
  stripePriceId: (plan: string, interval: string) => `price_${plan}_${interval}`,
  stripeClient: () => ({ checkout: { sessions: { create: mocks.create, expire: mocks.expire, list: mocks.open } } }),
}));
import { subscriptionCheckoutUrl } from '@/lib/billing/billing-checkout';

interface Attempt { id: string; plan: string; interval: string; parameters: object; sessionId: string | null }
let attempt: Attempt | undefined;
let attempts: number;
beforeEach(() => {
  vi.resetAllMocks();
  attempt = undefined;
  attempts = 0;
  // Keeps the one stored attempt of the organization, like its table.
  mocks.sql.mockImplementation(async (query: TemplateStringsArray, ...values: never[]) => {
    const text = query.join('?');
    if (text.includes('insert into')) {
      attempt = { id: `attempt_${++attempts}`, plan: values[1]!, interval: values[2]!, parameters: values[3]!, sessionId: null };
    } else if (text.includes('delete from')) attempt = undefined;
    else if (text.includes('update')) attempt!.sessionId = values[0]!;
    return attempt ? [attempt] : [];
  });
  Object.assign(mocks.sql, { json: (value: unknown) => value });
  mocks.open.mockImplementation(async function* () { yield { id: 'cs_unknown', client_reference_id: 'company' }; });
});

describe('a saved checkout attempt that did not open', () => {
  const checkout = (plan: 'pro' | 'growth') => subscriptionCheckoutUrl('company', 'owner', plan, 'monthly');
  const failFirst = (error: Error) => mocks.create.mockImplementation(async (_parameters, { idempotencyKey }) => {
    if (idempotencyKey === 'adport:checkout:attempt_1') throw error;
    return { id: 'cs_new', status: 'open', url: 'https://checkout.stripe.com/new' };
  });

  it.each([
    ['server error', new Stripe.errors.StripeAPIError({ type: 'api_error', message: 'Stripe failed' })],
    ['refused parameter', new Stripe.errors.StripeInvalidRequestError({ type: 'invalid_request_error', message: 'The price is inactive.' })],
  ])('gives way to a new choice after a %s that Stripe repeats', async (_name, error) => {
    failFirst(error);
    await expect(checkout('pro')).rejects.toThrow(error.message);
    expect(await checkout('growth')).toBe('https://checkout.stripe.com/new');
    expect(mocks.open).toHaveBeenCalledWith({ status: 'open', limit: 100, customer: 'cus_owned' });
    expect(mocks.expire).toHaveBeenCalledExactlyOnceWith('cs_unknown');
  });

  it('is repeated while the answer of Stripe is missing', async () => {
    failFirst(new Stripe.errors.StripeConnectionError({ type: 'api_error', message: 'Connection lost' }));
    await expect(checkout('pro')).rejects.toThrow('Connection lost');
    await expect(checkout('growth')).rejects.toThrow('Connection lost');
    expect(mocks.create.mock.calls[1]).toEqual(mocks.create.mock.calls[0]);
    expect(mocks.expire).not.toHaveBeenCalled();
  });
});
