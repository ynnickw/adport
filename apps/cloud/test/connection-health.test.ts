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
  expect(call).toHaveBeenCalledTimes(13);
  for (const [name, input] of call.mock.calls) {
    expect(name).toBe('campaigns_list');
    expect(input).toMatchObject({ account_id: 'enabled', limit: 1 });
  }
});

it('uses native read tools for tracking sources', async () => {
  const { runtime, call } = fixture();
  const results = await checkConnections(runtime, 'analytics');
  expect(results).toEqual({ gsc: 'connected', ga4: 'connected', posthog: 'connected', matomo: 'connected', gtm: 'connected' });
  expect(call.mock.calls.map(([tool]) => tool).sort()).toEqual(['analytics_goals', 'analytics_goals', 'analytics_goals', 'gsc_get_site', 'gtm_list_containers']);
});

it.each([['Apple Ads OAuth failed (HTTP 400, invalid_grant)', 'reconnect'], ['403 forbidden', 'limited'],
  ['permission denied', 'limited'], ['OAuth failed HTTP 503', 'unknown'], ['429 quota', 'unknown'], ['Timeout', 'unknown']])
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
