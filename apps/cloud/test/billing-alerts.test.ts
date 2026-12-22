import { afterEach, expect, it, vi } from 'vitest';
import { alertBillingFailure } from '@/lib/billing/alerts';

vi.mock('@/lib/env', () => ({ env: () => ({ RESEND_API_KEY: 'fixture', SUPPORT_NOTIFICATION_EMAIL: 'support@example.test' }) }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('groups retries by failure type and hour and keeps operator mail separate from invoices', async () => {
  vi.useFakeTimers();
  const send = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', send);
  await alertBillingFailure('webhook');
  await alertBillingFailure('webhook');
  await alertBillingFailure('reconciliation');
  vi.advanceTimersByTime(3600000);
  await alertBillingFailure('webhook');
  const keys = send.mock.calls.map(([, request]) => request.headers['idempotency-key']);
  expect(keys[0]).toEqual(keys[1]);
  expect(new Set(keys).size).toEqual(3);
  expect(JSON.parse(send.mock.calls[0]![1].body).to).toEqual(['support@example.test']);
});

it('leaves Stripe retries available if mail is down', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await expect(alertBillingFailure('webhook')).resolves.toBeUndefined();
});
