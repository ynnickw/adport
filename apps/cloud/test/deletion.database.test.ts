import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type Stripe from 'stripe';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  session: vi.fn(), revokeGoogle: vi.fn(), deleteUser: vi.fn(),
  subscriptions: { list: vi.fn(), retrieve: vi.fn(), cancel: vi.fn() }, sessions: { list: vi.fn(), expire: vi.fn() },
}));
vi.mock('stripe', () => ({ default: class { subscriptions = mocks.subscriptions; checkout = { sessions: mocks.sessions }; } }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/connections/platforms/google-oauth', async original => ({
  ...await original<typeof import('@/lib/connections/platforms/google-oauth')>(), revokeGoogleToken: mocks.revokeGoogle,
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ auth: { admin: { deleteUser: mocks.deleteUser } } }) }));
import { POST } from '@/app/api/deletion/route';
import { processStripeEvent } from '@/lib/billing/billing';
import { loginUsedElsewhere } from '@/lib/connections/shared-login';
import { closeDbForTests, db } from '@/lib/db';
import { editingMemberCapacity } from '@/lib/organizations/member-capacity';
import { createOrganization, createProject, leaveCompany, saveOrganizationMember } from '@/lib/organizations/workspaces';
import { connectProvider } from './connect-provider';
import { createApiKey, resolveMembership } from '@/lib/repository';
import type { CloudProvider, ProviderCredentialMap } from '@/lib/types';

const describeDatabase = process.env.ADPORT_RUN_DATABASE_TESTS === '1' ? describe : describe.skip;
describeDatabase('deleting projects and organizations', () => {
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const users: string[] = [];
  const events: string[] = [];
  let owner: string;
  let teammate: string;

  async function createUser(): Promise<string> {
    const { data, error } = await admin.auth.admin.createUser({ email: `deletion-${randomUUID()}@example.test`, password: 'Local-Deletion-Test-Passw0rd!', email_confirm: true });
    if (error || !data.user) throw error ?? new Error('Local fixture user failed');
    users.push(data.user.id);
    return data.user.id;
  }
  const exists = async (organizationId: string) => (await db()`select 1 from public.organization_groups where id = ${organizationId}`).length === 1;
  const remove = (projectId: string, userId = owner) => {
    mocks.session.mockResolvedValue({ organizationId: projectId, userId, role: 'owner', scopes: [] });
    return POST(new Request('https://app.adport.test/api/deletion', { method: 'POST', body: JSON.stringify({ organization_id: projectId, confirmation: 'DELETE' }) }));
  };
  const connect = <P extends CloudProvider>(organizationId: string, provider: P, credential: ProviderCredentialMap[P], userId = owner) =>
    connectProvider({ organizationId, userId, provider, credential });
  async function payingOrganization() {
    const id = await createOrganization(owner, 'Paying organization');
    const customer = `cus_${randomUUID()}`;
    const subscription = { id: `sub_${randomUUID()}`, customer, status: 'active', created: 1, metadata: { organizationId: id } } as unknown as Stripe.Subscription;
    await db()`update public.organization_subscriptions set plan = 'growth', status = 'active', billing_provider = 'stripe',
      provider_customer_id = ${customer}, provider_subscription_id = ${subscription.id} where organization_id = ${id}`;
    const ended = { ...subscription, id: 'sub_ended', status: 'canceled' };
    mocks.subscriptions.list.mockResolvedValue({ data: [ended, subscription], has_more: false });
    mocks.sessions.list.mockImplementation(async function* () {
      yield { id: 'cs_open', client_reference_id: id };
      yield { id: 'cs_other', client_reference_id: 'another-organization' };
    });
    return { id, customer, subscription };
  }

  beforeAll(async () => {
    owner = await createUser();
    teammate = await createUser();
  });
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.deleteUser.mockImplementation((id: string) => admin.auth.admin.deleteUser(id));
  });
  afterAll(async () => {
    if (events.length) await db()`delete from private.billing_events where event_id in ${db()(events)}`;
    if (users.length) {
      const groups = db()`select organization_group_id from public.organization_group_memberships where user_id in ${db()(users)}`;
      await db()`delete from public.organizations where organization_group_id in (${groups}) and id <> organization_group_id`;
      await db()`delete from public.organizations where organization_group_id in (${groups})`;
      for (const id of users) await admin.auth.admin.deleteUser(id);
    }
    await closeDbForTests();
  });

  it('ends the subscription and the open checkout before it deletes an organization', async () => {
    const { id, customer, subscription } = await payingOrganization();
    mocks.subscriptions.cancel.mockImplementation(async () => { expect(await exists(id)).toBe(true); });
    expect((await remove(id)).status).toBe(200);
    expect(mocks.sessions.list).toHaveBeenCalledWith(expect.objectContaining({ customer, status: 'open' }));
    expect(mocks.sessions.expire.mock.calls).toEqual([['cs_open']]);
    expect(mocks.subscriptions.cancel.mock.calls).toEqual([[subscription.id]]);
    expect(await exists(id)).toBe(false);
  });

  it.each(['list', 'cancel'] as const)('deletes nothing when Stripe does not answer the subscription %s', async method => {
    const { id } = await payingOrganization();
    await connect(id, 'google', { refreshToken: 'paying-google' });
    mocks.subscriptions[method].mockRejectedValue(new Error('Stripe unavailable: req_fixture'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await remove(id);
    log.mockRestore();
    expect(response.ok).toBe(false);
    expect((await response.json()).error).toMatch(/^Stripe did not confirm .* nothing was deleted/);
    expect(await exists(id)).toBe(true);
    expect(mocks.revokeGoogle).not.toHaveBeenCalled();
    expect((await db()`select 1 from private.provider_credentials where organization_id = ${id}`).length).toBe(1);
  });

  it('acknowledges Stripe events of a deleted organization once its subscription has ended', async () => {
    const { id, subscription } = await payingOrganization();
    await remove(id);
    const event = { id: `evt_${randomUUID()}`, type: 'customer.subscription.updated', data: { object: subscription } } as unknown as Stripe.Event;
    events.push(event.id);
    mocks.subscriptions.retrieve.mockResolvedValueOnce(subscription);
    await expect(processStripeEvent(event)).rejects.toThrow('not bound to an Adport organization');
    mocks.subscriptions.retrieve.mockResolvedValueOnce({ ...subscription, status: 'canceled' });
    expect(await processStripeEvent(event)).toBe('ignored');
  });

  it('releases the seat of an editor who worked only in the deleted project', async () => {
    const company = await createOrganization(owner, 'Seats');
    await db()`update public.organization_subscriptions set plan = 'pro', status = 'active' where organization_id = ${company}`;
    const project = await createProject(owner, company, 'Client');
    await saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: teammate, role: 'member', projectIds: [project] });
    expect((await editingMemberCapacity(company)).count).toBe(2);
    expect((await remove(project)).status).toBe(200);
    expect((await editingMemberCapacity(company)).count).toBe(1);
    expect(mocks.subscriptions.list).not.toHaveBeenCalled();
    expect(mocks.deleteUser).not.toHaveBeenCalled();
  });

  it('withdraws Google access only with the last project that may use the login', async () => {
    const person = await createUser();
    const company = await createOrganization(person, 'Agency');
    const [first, second] = [await createProject(person, company, 'First'), await createProject(person, company, 'Second')];
    const outside = await createOrganization(person, 'Own organization');
    const google = await connect(first, 'google', { refreshToken: 'first' }, person);
    const tagManager = await connect(first, 'gtm', { refreshToken: 'first-gtm' }, person);
    // Within one project only the disconnect of a single service has to spare the others.
    expect(await loginUsedElsewhere('google', google, 'connection')).toBe(true);
    expect(await loginUsedElsewhere('google', google, 'project')).toBe(false);
    await connect(first, 'meta', { accessToken: 'first-meta' }, person);
    expect(await loginUsedElsewhere('gtm', tagManager, 'project')).toBe(false);

    // Another person of the same organization, then the same person in another organization.
    await db()`update public.connections set connected_by = ${teammate} where id = ${await connect(second, 'ga4', { refreshToken: 'second' }, person)}`;
    expect(await loginUsedElsewhere('google', google, 'project')).toBe(true);
    await db()`delete from public.connections where organization_id = ${second}`;
    await connect(outside, 'google', { refreshToken: 'outside' }, person);
    expect((await remove(first, person)).status).toBe(200);
    expect(mocks.revokeGoogle).not.toHaveBeenCalled();

    expect((await remove(outside, person)).status).toBe(200);
    expect(mocks.revokeGoogle.mock.calls).toEqual([['outside']]);
  });

  it('deletes the login of a person who created an organization and left it', async () => {
    const founder = await createUser();
    const own = (await resolveMembership(founder)).organizationId;
    const shared = await createOrganization(founder, 'Handed over');
    await db()`update public.organization_subscriptions set plan = 'pro', status = 'active' where organization_id = ${shared}`;
    await saveOrganizationMember({ actorUserId: founder, organizationId: shared, userId: owner, role: 'owner', projectIds: [] });
    await connect(shared, 'meta', { accessToken: 'handed-over' }, founder);
    await createApiKey({ organizationId: shared, userId: founder, name: 'Old key', scopes: ['tools:read'] });
    await leaveCompany(founder, shared);

    expect(await (await remove(own, founder)).json()).toEqual({ deleted: true });
    expect((await admin.auth.admin.getUserById(founder)).data.user).toBeNull();
    expect(await db()`select connected_by from public.connections where organization_id = ${shared}`).toEqual([{ connectedBy: null }]);
    expect(await exists(shared)).toBe(true);
  });

  it('says so when the login could not be deleted with the last organization', async () => {
    const person = await createUser();
    const own = (await resolveMembership(person)).organizationId;
    mocks.deleteUser.mockResolvedValue({ data: { user: null }, error: new Error('Auth unavailable') });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await remove(own, person);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Login was not deleted'), person, 'Auth unavailable');
    log.mockRestore();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true, login_deletion_failed: true });
    expect(await exists(own)).toBe(false);
  });
});
