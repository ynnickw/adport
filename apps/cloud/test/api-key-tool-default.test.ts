import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  session: vi.fn(), connected: vi.fn(), create: vi.fn(), save: vi.fn(), revoke: vi.fn(), sql: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', () => ({ db: () => mocks.sql }));
vi.mock('@/lib/billing/plans', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/billing/plans')>(),
  getOrganizationEntitlement: async () => ({ plan: { id: 'free', name: 'Free', maxMembers: 1 } }),
}));
vi.mock('@/lib/product-analytics/plan-limit-analytics', () => ({ capturePlanLimitReached: vi.fn() }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/repository', () => ({ createApiKey: mocks.create, revokeApiKey: mocks.revoke }));
vi.mock('@/lib/assistants/tool-catalog', () => ({ connectedCatalogProviders: mocks.connected, saveToolSelection: mocks.save }));
import { POST } from '@/app/api/api-keys/route';

const project = '11111111-1111-4111-8111-111111111111';
const principal = { organizationId: project, userId: 'fixture-user', role: 'owner', scopes: ['tools:read'] };
const created = { id: 'fixture-key', key: 'test-key' };

function createKey(selection?: unknown, scopes = ['tools:read']) {
  return POST(new Request('https://app.adport.test/api/api-keys', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ organization_id: project, name: 'Fixture', scopes, selection }),
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue(principal);
  mocks.create.mockResolvedValue(created);
});

it('defaults a new API key to Standard for its connected providers', async () => {
  mocks.connected.mockResolvedValue({ [project]: ['google', 'meta'] });
  expect((await createKey()).status).toBe(201);
  expect(mocks.connected).toHaveBeenCalledWith([project]);
  expect(mocks.save).toHaveBeenCalledWith({ ...principal, apiKeyId: created.id }, { profile: 'standard', providers: ['google', 'meta'] });
});

it('selects all platforms when none is connected yet', async () => {
  mocks.connected.mockResolvedValue({});
  expect((await createKey()).status).toBe(201);
  expect(mocks.save).toHaveBeenCalledWith({ ...principal, apiKeyId: created.id }, { profile: 'standard', providers: null });
});

it('honors an explicit Full selection across all providers', async () => {
  const selection = { profile: 'full', providers: null };
  expect((await createKey(selection)).status).toBe(201);
  expect(mocks.connected).not.toHaveBeenCalled();
  expect(mocks.save).toHaveBeenCalledWith({ ...principal, apiKeyId: created.id }, selection);
});

it('creates no key when ad changes are requested without an editing seat', async () => {
  mocks.connected.mockResolvedValue({});
  mocks.sql.mockResolvedValue([{ count: 3, existing: false }]);
  const response = await createKey(undefined, ['tools:read', 'tools:write']);
  expect(response.status).toBe(402);
  expect(await response.json()).toMatchObject({
    error: expect.stringContaining('You do not have an editing seat'),
    planLimit: { kind: 'members', currentPlan: 'Free', recommendedPlan: 'growth' },
  });
  expect(mocks.create).not.toHaveBeenCalled();
});

it('keeps ad changes on a key when the person has an editing seat', async () => {
  mocks.connected.mockResolvedValue({});
  mocks.session.mockResolvedValue({ ...principal, scopes: ['tools:read', 'tools:write'] });
  expect((await createKey(undefined, ['tools:read', 'tools:write'])).status).toBe(201);
  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ scopes: ['tools:read', 'tools:write'] }));
});
