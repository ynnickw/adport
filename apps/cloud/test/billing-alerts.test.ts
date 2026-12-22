import { afterEach, expect, it, vi } from 'vitest';
import { alertBillingFailure } from '@/lib/billing/alerts';

const mocks = vi.hoisted(() => ({ sendNoticeOnce: vi.fn() }));
vi.mock('@/lib/env', () => ({ env: () => ({ SUPPORT_NOTIFICATION_EMAIL: 'support@example.test' }) }));
vi.mock('@/lib/email/send', () => ({ emailReady: () => true, sendNoticeOnce: mocks.sendNoticeOnce }));
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

it('groups retries by failure type and hour and keeps operator mail separate from invoices', async () => {
  vi.useFakeTimers();
  mocks.sendNoticeOnce.mockResolvedValue({ status: 'sent', id: null });
  await alertBillingFailure('webhook');
  await alertBillingFailure('webhook');
  await alertBillingFailure('reconciliation');
  vi.advanceTimersByTime(3600000);
  await alertBillingFailure('webhook');
  const keys = mocks.sendNoticeOnce.mock.calls.map(([key]) => key);
  expect(keys[0]).toEqual(keys[1]);
  expect(new Set(keys).size).toEqual(3);
  expect(mocks.sendNoticeOnce.mock.calls[0]![1].to).toEqual('support@example.test');
});

it('leaves Stripe retries available if mail is down', async () => {
  mocks.sendNoticeOnce.mockRejectedValue(new Error('offline'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await expect(alertBillingFailure('webhook')).resolves.toBeUndefined();
});
