import { beforeEach, expect, it, vi } from 'vitest';
import { samlConnection, verifiedUser, workDomain } from '@/lib/auth/saml';
import catalog from '@/lib/billing/plan-catalog.json';

const mocks = vi.hoisted(() => ({ sql: vi.fn(), entitlement: vi.fn(), getUser: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: () => mocks.sql }));
vi.mock('@/lib/billing/plans', () => ({ getOrganizationEntitlement: mocks.entitlement }));
const connection = { providerId: 'issuer', organizationGroupId: 'company', projectId: 'project' };
const client = { auth: { getUser: mocks.getUser } } as unknown as Parameters<typeof verifiedUser>[0];
const user = { email: 'Alice@Company.test', identities: [{ provider: 'sso:issuer' }] };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.sql.mockResolvedValue([connection]);
  mocks.entitlement.mockResolvedValue({ plan: catalog.business, billingOrganizationId: 'company' });
  mocks.getUser.mockResolvedValue({ data: { user }, error: null });
});

it('looks up only the exact normalized work domain', async () => {
  expect(workDomain(' Alice@Company.test ')).toBe('company.test');
  for (const value of ['x@company.test@other.test', '@company.test', 'x@company.test/path', 'x@company..test']) {
    expect(await samlConnection(value)).toBeUndefined();
  }
  expect(mocks.sql).not.toHaveBeenCalled();
  expect(await samlConnection(user.email)).toEqual(connection);
  expect(mocks.sql.mock.calls[0]!.slice(1)).toEqual(['company.test']);
});

it.each(Object.values(catalog))('checks the active $name entitlement on session use', async plan => {
  mocks.entitlement.mockResolvedValue({ plan, billingOrganizationId: 'company' });
  const eligible = ['business', 'enterprise'].includes(plan.id);
  const result = await verifiedUser(client);
  expect(result.data.user).toEqual(eligible ? user : null);
  expect(result.samlGroup).toBe(eligible ? 'company' : undefined);
});

it('rejects mismatched providers, moved projects and disabled connections', async () => {
  mocks.sql.mockResolvedValueOnce([{ ...connection, providerId: 'other' }]);
  expect((await verifiedUser(client)).data.user).toBeNull();
  mocks.entitlement.mockResolvedValueOnce({ plan: catalog.enterprise, billingOrganizationId: 'other' });
  expect((await verifiedUser(client)).data.user).toBeNull();
  mocks.sql.mockResolvedValueOnce([]);
  expect((await verifiedUser(client)).data.user).toBeNull();
});

it('never infers a company identity from user-editable metadata or email', async () => {
  mocks.getUser.mockResolvedValue({ data: { user: { email: user.email, user_metadata: { provider: 'sso:issuer' } } }, error: null });
  expect((await verifiedUser(client)).samlGroup).toBeUndefined();
  expect(mocks.sql).not.toHaveBeenCalled();
});
