import { expect, it, vi } from 'vitest';
import type { AdportRuntime, AdProvider } from '@adport/core';
import { AccountScopedProvider } from '@/lib/connections/account-scope';
import { checkConnections, failedCheck } from '@/lib/connections/health';
import { CLOUD_PROVIDERS } from '@/lib/types';

function fixture() {
  const providers = CLOUD_PROVIDERS.map(id => new AccountScopedProvider({ id } as AdProvider,
    new Set(id === 'pinterest' ? [] : ['enabled', 'second'])));
  const call = vi.fn(async (_tool: string, input: { provider?: string }) => {
    if (input.provider === 'linkedin') throw new Error('linkedin: OAuth refresh_token failed (HTTP 400)');
    return { campaigns: [] };
  });
  return { call, runtime: { ctx: { providers: { list: () => providers } }, registry: { call } } as unknown as AdportRuntime };
}

it('isolates grant failures, accepts empty results and skips disabled accounts', async () => {
  const { runtime, call } = fixture();
  const results = await checkConnections(runtime, 'advertising');
  expect(results).toMatchObject({ linkedin: 'reconnect', pinterest: 'empty', google: 'connected', ebay: 'connected' });
  expect(call).toHaveBeenCalledTimes(25);
  for (const [name, input] of call.mock.calls) {
    expect(name).toBe('campaigns_list');
    expect(input).toMatchObject({ account_id: expect.stringMatching(/^(enabled|second)$/), limit: 1 });
  }
});

it('uses native read tools for tracking sources', async () => {
  const { runtime, call } = fixture();
  const results = await checkConnections(runtime, 'analytics');
  expect(results).toEqual({ gsc: 'connected', ga4: 'connected', posthog: 'connected', matomo: 'connected', gtm: 'connected' });
  expect(call.mock.calls.map(([tool]) => tool).sort()).toEqual(Array(6).fill('analytics_goals').concat('gsc_get_site', 'gsc_get_site', 'gtm_list_containers', 'gtm_list_containers'));
});

it.each([['Apple Ads OAuth failed (HTTP 400, invalid_grant)', 'reconnect'], ['403 forbidden', 'limited'],
  ['permission denied', 'limited'], ['OAuth failed HTTP 503', 'temporary'], ['429 quota', 'rate_limit'], ['Timeout', 'temporary']])
('classifies %s without exposing upstream details', (message, status) => {
  expect(failedCheck(new Error(message))).toBe(status);
});

it('rechecks only the requested platform within its category', async () => {
  const { runtime, call } = fixture();
  expect(await checkConnections(runtime, 'advertising', 'linkedin')).toEqual({ linkedin: 'reconnect' });
  expect(await checkConnections(runtime, 'advertising', 'gtm')).toEqual({});
  expect(call).toHaveBeenCalledTimes(1);
});

it.each([40102, 40104, 40105, 40106])('recognizes TikTok token refusal %i without relying on translated text', code => {
  expect(failedCheck(new Error(`TikTok API error ${code}: Invalid access token`))).toBe('reconnect');
});

it('checks later enabled accounts and stops at a provider rate limit', async () => {
  const { runtime, call } = fixture();
  call.mockResolvedValueOnce({ campaigns: [] }).mockRejectedValueOnce(new Error('403 denied'));
  expect(await checkConnections(runtime, 'advertising', 'google')).toEqual({ google: 'limited' });
  expect(call.mock.calls[1]?.[1]).toMatchObject({ account_id: 'second' });
  call.mockClear().mockRejectedValueOnce(new Error('429'));
  expect(await checkConnections(runtime, 'advertising', 'google')).toEqual({ google: 'rate_limit' });
  expect(call).toHaveBeenCalledTimes(1);
});

it('bounds large accounts and reports incomplete coverage', async () => {
  const { runtime, call } = fixture();
  const source = new AccountScopedProvider({ id: 'google' } as AdProvider, new Set(Array.from({ length: 51 }, (_, i) => String(i))));
  vi.spyOn(runtime.ctx.providers, 'list').mockReturnValue([source]);
  expect(await checkConnections(runtime, 'advertising')).toEqual({ google: 'partial' });
  expect(call).toHaveBeenCalledTimes(16);
});

it('only records attributable assistant reads and sign-in failures', async () => {
  const { observedRead } = await import('@/lib/connections/read-health');
  const scope = { provider: 'google', account_ids: ['one'] };
  expect(observedRead('report', scope)).toEqual([{ provider: 'google', account: 'one', status: 'connected' }]);
  expect(observedRead('report', { ...scope, account_ids: ['one', 'two'] })).toEqual([]);
  expect(observedRead('report', scope, '429 quota')).toEqual([]);
  expect(observedRead('report', scope, 'invalid_grant')[0]?.status).toBe('reconnect');
  expect(observedRead('gsc_get_site', { account_id: 'site' })[0]?.provider).toBe('gsc');
  expect(observedRead('accounts_list', scope)).toEqual([]);
});
