import { expect, it, vi } from 'vitest';
import type { TenantPrincipal } from '@/lib/types';
import { readReport } from '@/lib/runtime/reads';

const result = vi.hoisted(() => ({ errors: [] as object[] }));
vi.mock('@/lib/repository', () => ({ listConnections: async () => [{ status: 'connected' }] }));
vi.mock('@/lib/runtime/runtime', () => ({
  createTenantRuntime: async () => ({ ctx: {}, registry: { call: async () => ({ rows: [], truncated: false, errors: result.errors }) } }),
}));

const deleted = 'Meta did not return the results of deleted campaigns in account 1. The totals can be too low.';
const refused = 'Account 333 could not be read.';
it.each([
  ['shows missing results as they are', { provider: 'meta', message: deleted, missing: deleted }, deleted],
  ['names the refused account without the text of the platform', { provider: 'google', message: `${refused} google: HTTP 403 secret-token`, missing: refused }, `${refused} Google Ads denied this request (HTTP 403). Check API application approval, advertising permissions, and account access. Reauthorization alone may not resolve it.`],
  ['describes a failed platform', { provider: 'google', message: 'google: HTTP 503 secret-token' }, 'Google Ads is temporarily unavailable. Retry in a moment.'],
])('%s', async (_name, error, message) => {
  result.errors = [error];
  expect(await readReport({ organizationId: 'org' } as TenantPrincipal, 'last_7_days')).toMatchObject({ ok: true, warnings: [{ provider: error.provider, message }] });
});
