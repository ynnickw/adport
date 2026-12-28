import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTenantRuntime, discoverProviderAccounts } from '@/lib/runtime/runtime';
import { providerAllowedForOrganization } from '@/lib/connections/provider-rollout';
import { resetEnvForTests } from '@/lib/env';

const mocks = vi.hoisted(() => ({ query: vi.fn(), credentials: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: () => mocks.query }));
vi.mock('@/lib/repository', async () => (await import('./fixtures/runtime-repository')).runtimeRepository([], mocks.credentials));
beforeEach(() => {
  vi.stubEnv('ADPORT_SYNTHETIC_REVIEWER_ORGANIZATION_IDS', 'reviewer-org'); resetEnvForTests();
  mocks.query.mockReset();
  mocks.credentials.mockReset().mockResolvedValue({});
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No network allowed'); }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetEnvForTests(); });

it('retires reviewer runtime for sessions and unscoped discovery without exposing demo or real tools', async () => {
  await expect(discoverProviderAccounts({ organizationId: 'reviewer-org', scopes: [] }, 'spotify', { refreshToken: 'candidate' }))
    .rejects.toMatchObject({ status: 403, message: expect.stringContaining('retired') });
  await expect(createTenantRuntime({ organizationId: 'reviewer-org', scopes: [] })).rejects.toMatchObject({ status: 403 });
  expect(mocks.credentials).not.toHaveBeenCalled();
  for (const id of ['google', 'meta', 'tiktok', 'apple', 'microsoft', 'reddit', 'snapchat', 'spotify', 'pinterest', 'linkedin', 'x'] as const) expect(providerAllowedForOrganization(id, 'reviewer-org')).toBe(false);
  expect(mocks.query).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
it('cannot be enabled by a normal organization or a matching substring', async () => {
  await createTenantRuntime({ organizationId: 'reviewer', scopes: [] });
  expect(mocks.credentials).toHaveBeenCalledWith('reviewer', false);
  expect(mocks.query).not.toHaveBeenCalled();
});
