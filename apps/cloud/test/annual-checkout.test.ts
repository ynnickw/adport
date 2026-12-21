import { expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/pay/route';

const stripe = vi.hoisted(() => ({ checkout: vi.fn(), receipt: vi.fn() }));
vi.mock('@/lib/billing/billing', () => ({ billingConfigured: () => true }));
vi.mock('@/lib/billing/annual-checkout', () => ({ annualCheckout: stripe.checkout, annualReceipt: stripe.receipt }));

const post = (body: string) => POST(new Request('https://app.adport.dev/pay', { method: 'POST', body }));

it('keeps previews inert and limits checkout redirects to Stripe', async () => {
  expect(GET().headers.get('referrer-policy')).toBe('no-referrer');
  expect(stripe.checkout).not.toHaveBeenCalled();
  stripe.checkout.mockResolvedValueOnce('https://checkout.stripe.com/c/pay/example');
  const result = await post('token');
  expect(result.headers.get('cache-control')).toContain('no-store');
  expect(await result.json()).toEqual({ url: 'https://checkout.stripe.com/c/pay/example' });
  stripe.checkout.mockResolvedValueOnce(null);
  expect((await post('expired')).status).toBe(410);
  stripe.checkout.mockResolvedValueOnce('https://example.test/');
  expect((await post('token')).status).toBe(503);
});

it('returns a hosted invoice after checkout without offering another payment', async () => {
  stripe.receipt.mockResolvedValueOnce('https://invoice.stripe.com/example');
  expect(await (await post('receipt=cs_test_fixture')).json()).toEqual({ url: 'https://invoice.stripe.com/example' });
  expect(stripe.receipt).toHaveBeenCalledWith('cs_test_fixture');
});
