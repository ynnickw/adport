import { recordReadHealth } from '@/lib/connections/read-health';
import { listConnections } from '@/lib/repository';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { closeDbForTests, db } from '@/lib/db';
import { admin, describeDatabase } from './fixtures/supabase';
import { DEFAULT_POLICY, PolicyEngine } from '@adport/core';
import { createMockContext } from '../../../packages/core/test/fixtures/mock-provider.js';
import {
  authenticateApiKey,
  createApiKey,
  PostgresAuditStore,
  PostgresPendingStore,
  resolveMembership,
  revokeApiKey,
  loadProviderCredential,
  loadProviderCredentials,
  listOrganizationAdAccounts,
  PostgresFindingsStore,
  setOrganizationAdAccountEnabled,
  createOAuthTransaction,
  consumeOAuthTransaction,
  getOrganizationPolicy,
} from '@/lib/repository';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { processStripeEvent, stripeClient } from '@/lib/billing/billing';
import { PLANS } from '@/lib/billing/plans';
import { listOrganizationProjects } from '@/lib/organizations/workspaces';
import { getOnboardingState, updateOnboardingState } from '@/lib/organizations/onboarding';
import { createFeedbackMessage } from '@/lib/support/support';
import { resetEnvForTests } from '@/lib/env';
import {
  changeOrganizationMemberRole,
  listOrganizationMembers,
  removeOrganizationMember,
  updateOrganizationSettings,
} from '@/lib/organizations/tenant-admin';
import { acceptMemberInvitation, sendMemberInvitation } from '@/lib/organizations/member-invitations';
import { connectProvider } from './connect-provider';

const deliverInvitation = vi.hoisted(() => vi.fn(async (_email: string, _token: string, userId: string | null) => userId!));
vi.mock('@/lib/organizations/invitation-email', () => ({ sendMemberInvitationEmail: deliverInvitation }));

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;

describeDatabase('Supabase tenant boundary', () => {
  const password = 'Local-Test-Passw0rd!';
  const users: string[] = [];
  let firstUserId: string;
  let firstOrgId: string;
  let secondOrgId: string;
  let secondUserId: string;
  let secondEmail: string;
  let firstAccessToken: string;

  beforeAll(async () => {
    for (const label of ['first', 'second']) {
      const email = `${label}-${randomUUID()}@example.test`;
      const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (error || !data.user) throw error ?? new Error('User creation failed');
      users.push(data.user.id);
      const client = createClient(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
      const signedIn = await client.auth.signInWithPassword({ email, password });
      if (signedIn.error || !signedIn.data.session) throw signedIn.error ?? new Error('Sign in failed');
      const membership = await resolveMembership(data.user.id);
      if (label === 'first') {
        firstUserId = data.user.id;
        firstOrgId = membership.organizationId;
        firstAccessToken = signedIn.data.session.access_token;
      } else {
        secondOrgId = membership.organizationId;
        secondUserId = data.user.id;
        secondEmail = email;
      }
    }
  });

  afterAll(async () => {
    await db()`delete from public.organizations where id in ${db()([firstOrgId, secondOrgId])}`;
    for (const id of users) await admin.auth.admin.deleteUser(id);
    await closeDbForTests();
  });

  it('creates a personal tenant through the auth trigger and enforces RLS', async () => {
    const firstUserClient = createClient(url, publishableKey, {
      global: { headers: { Authorization: `Bearer ${firstAccessToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const own = await firstUserClient.from('organizations').select('id');
    expect(own.error).toBeNull();
    expect(own.data).toEqual([{ id: firstOrgId }]);
    const other = await firstUserClient.from('organizations').select('id').eq('id', secondOrgId);
    expect(other.error).toBeNull();
    expect(other.data).toEqual([]);
  });

  it.each(['pinterestPinManagement', 'pinterestSecretPins', 'pinterestCatalogManagement'] as const)('keeps %s in a tenant/user-bound encrypted one-use OAuth transaction', async option => {
    const state = randomUUID();
    await createOAuthTransaction({ organizationId: firstOrgId, userId: firstUserId, provider: 'pinterest', state, verifier: 'local-test-verifier', [option]: true });
    await expect(consumeOAuthTransaction('pinterest', state, secondUserId)).rejects.toThrow('invalid');
    expect(await consumeOAuthTransaction('pinterest', state, firstUserId)).toMatchObject({ organizationId: firstOrgId, verifier: 'local-test-verifier', [option]: true });
    await expect(consumeOAuthTransaction('pinterest', state, firstUserId)).rejects.toThrow('already used');
    const foreignState = randomUUID();
    await createOAuthTransaction({ organizationId: firstOrgId, userId: firstUserId, provider: 'google', state: foreignState, verifier: 'local-test-verifier', [option]: true });
    expect(await consumeOAuthTransaction('google', foreignState, firstUserId)).not.toHaveProperty(option);
  });

  it('persists first-run progress and tenant-scoped support messages', async () => {
    const principal = { organizationId: firstOrgId, userId: firstUserId, role: 'owner' as const, scopes: [] };
    expect(await getOnboardingState(firstOrgId)).toMatchObject({ currentStep: 'welcome', completedAt: null });
    await updateOnboardingState(principal, { currentStep: 'agent', selectedAgent: 'codex' });
    expect(await getOnboardingState(firstOrgId)).toMatchObject({ currentStep: 'agent', selectedAgent: 'codex', completedAt: null });
    const feedback = await createFeedbackMessage({
      principal, kind: 'feedback', subject: 'Onboarding feedback',
      message: 'The setup sequence is clear and keeps account selection explicit.', pagePath: '/onboarding',
    });
    expect(feedback).toMatchObject({ kind: 'feedback', pagePath: '/onboarding' });
    const otherTenantRows = await db()<Array<{ count: number }>>`
      select count(*)::int as count from public.feedback where organization_id = ${secondOrgId} and id = ${feedback.id}
    `;
    expect(otherTenantRows[0]?.count).toBe(0);
    await expect(updateOnboardingState(principal, { currentStep: 'complete', selectedAgent: 'codex', complete: true })).rejects.toThrow(/run a read/);
    expect((await getOnboardingState(firstOrgId)).completedAt).toBeNull();
  });

  it('allows skipping and resuming setup without losing the saved step or affecting other projects', async () => {
    const principal = { organizationId: secondOrgId, userId: secondUserId, role: 'owner' as const, scopes: [] };
    await updateOnboardingState(principal, { currentStep: 'accounts', selectedAgent: 'claude', skip: true });
    const skipped = await getOnboardingState(secondOrgId);
    expect(skipped).toMatchObject({ currentStep: 'accounts', selectedAgent: 'claude' });
    expect(skipped.completedAt).toBeNull();
    expect(skipped.skippedAt).toBeInstanceOf(Date);
    await updateOnboardingState(principal, { currentStep: 'agent' });
    expect(await getOnboardingState(secondOrgId)).toMatchObject({ currentStep: 'agent', completedAt: null, skippedAt: skipped.skippedAt });
    expect((await getOnboardingState(firstOrgId)).currentStep).toBe('agent');
    await expect(updateOnboardingState({ ...principal, role: 'viewer' }, { currentStep: 'welcome', skip: true })).rejects.toThrow('Owner or admin');
  });

  it('encrypts Google refresh tokens and never stores plaintext', async () => {
    await connectProvider({ organizationId: firstOrgId, userId: firstUserId, provider: 'google', credential: { refreshToken: 'refresh-token-plain' } });
    const stored = await loadProviderCredential(firstOrgId, 'google');
    expect(stored?.refreshToken).toBe('refresh-token-plain');
    const raw = await db()<Array<{ ciphertext: string }>>`
      select ciphertext from private.provider_credentials where organization_id = ${firstOrgId}
    `;
    expect(raw[0]?.ciphertext).not.toContain('refresh-token-plain');
  });

  it('shows an API key once, authenticates its digest, and revokes it', async () => {
    const created = await createApiKey({
      organizationId: firstOrgId,
      userId: firstUserId,
      name: 'integration test',
      scopes: ['tools:read', 'tools:write'],
    });
    expect(created.key).toMatch(/^adp_/);
    expect((await authenticateApiKey(created.key))?.organizationId).toBe(firstOrgId);
    expect(await revokeApiKey({ organizationId: firstOrgId, userId: firstUserId, scopes: [] }, created.id)).toBe(true);
    expect(await authenticateApiKey(created.key)).toBeUndefined();
  });

  it('enforces the configured active-account limit', async () => {
    const connections = await db()<Array<{ id: string }>>`
      select id from public.connections where organization_id = ${firstOrgId} and provider = 'google'
    `;
    for (const id of ['1234567890', '9999999999']) await db()`
      insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, currency)
      values (${firstOrgId}, ${connections[0]!.id}, 'google', ${id}, 'Local account', 'EUR')`;
    const inventory = await listOrganizationAdAccounts(firstOrgId);
    expect(inventory).toHaveLength(2);
    expect(inventory.filter((account) => account.enabled)).toHaveLength(0);
    await setOrganizationAdAccountEnabled({
      principal: { organizationId: firstOrgId, userId: firstUserId, role: 'owner', scopes: [] },
      provider: 'google', accountId: inventory[0]!.accountId, enabled: true, maxActiveAccounts: 1,
      currentPlan: 'Reader', recommendedPlan: 'pro',
    });
    const probe = { provider: 'google', account: inventory[0]!.accountId };
    const now = new Date();
    await recordReadHealth(firstOrgId, now, [{ ...probe, status: 'connected' }]);
    await recordReadHealth(firstOrgId, new Date(+now + 10), [{ ...probe, status: 'reconnect' }]);
    await recordReadHealth(firstOrgId, new Date(+now + 5), [{ ...probe, status: 'connected' }]);
    const summary = async () => (await listConnections(firstOrgId)).find(c => c.provider === 'google');
    const toReconnect = async () => (await listOrganizationProjects(firstUserId, firstOrgId)).find(project => project.id === firstOrgId)?.broken;
    expect(await summary()).toMatchObject({ readRejected: true, lastAccountRead: now });
    expect(await toReconnect()).toBe(1);
    await recordReadHealth(firstOrgId, new Date(+now + 20), [
      { ...probe, status: 'connected' }, { ...probe, account: inventory[1]!.accountId, status: 'reconnect' },
    ]);
    expect((await summary())?.readRejected).toBe(false);
    expect(await toReconnect()).toBe(0);
    const inactive = inventory[1]!;
    await expect(setOrganizationAdAccountEnabled({
      principal: { organizationId: firstOrgId, userId: firstUserId, role: 'owner', scopes: [] },
      provider: 'google', accountId: inactive.accountId, enabled: true, maxActiveAccounts: 1,
      currentPlan: 'Reader', recommendedPlan: 'pro',
    })).rejects.toThrow(/Disable another account first/);
  });

  it('persists findings inside the organization boundary', async () => {
    const store = new PostgresFindingsStore(firstOrgId);
    const now = new Date().toISOString();
    await store.save({
      id: 'test-rule:google:1234567890:c1',
      ruleId: 'test-rule',
      severity: 'warn',
      provider: 'google',
      accountId: '1234567890',
      entity: { level: 'campaign', id: 'c1', name: 'Campaign' },
      title: 'Test finding',
      detail: 'Evidence',
      recommendation: 'Review it',
      metrics: {},
      dateRange: { start: '2026-08-01', end: '2026-08-27' },
      status: 'open',
      createdAt: now,
      updatedAt: now,
    });
    expect(await store.get('test-rule:google:1234567890:c1')).toMatchObject({ status: 'open', provider: 'google' });
    await store.setStatus('test-rule:google:1234567890:c1', 'dismissed');
    expect(await store.list({ status: 'dismissed' })).toHaveLength(1);
    expect(await new PostgresFindingsStore(secondOrgId).list()).toEqual([]);

    // The nightly job forgets open findings, but not the decision to dismiss or apply one.
    const [dismissed] = await store.list();
    const old = new Date(Date.now() - 31 * 86_400_000).toISOString();
    for (const status of ['open', 'dismissed', 'applied'] as const) await store.save({ ...dismissed!, id: status, status, updatedAt: old });
    await db()`select private.apply_data_retention()`;
    expect((await store.list()).map(finding => finding.id).sort()).toEqual(['applied', 'dismissed', 'test-rule:google:1234567890:c1']);
  });

  it('downscales active account access when Stripe returns a subscription to Free', async () => {
    await db()`update public.organization_subscriptions set plan = 'pro', status = 'active' where organization_id = ${firstOrgId}`;
    process.env.STRIPE_OPERATOR_PRICE_ID = 'price_operator_test';
    process.env.STRIPE_AGENCY_PRICE_ID = 'price_agency_test';
    resetEnvForTests();
    const connections = await db()<Array<{ id: string }>>`
      select id from public.connections where organization_id = ${firstOrgId} and provider = 'google'
    `;
    for (const id of ['8888888888', '7777777777']) await db()`
      insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, currency)
      values (${firstOrgId}, ${connections[0]!.id}, 'google', ${id}, 'Local account', 'EUR')`;
    for (const account of await listOrganizationAdAccounts(firstOrgId)) {
      await setOrganizationAdAccountEnabled({
        principal: { organizationId: firstOrgId, userId: firstUserId, role: 'owner', scopes: [] },
        provider: 'google', accountId: account.accountId, enabled: true, maxActiveAccounts: 4,
        currentPlan: 'Pro', recommendedPlan: 'growth',
      });
    }
    const billingEvent = {
      id: `evt_${randomUUID()}`,
      type: 'customer.subscription.deleted',
      data: {
        object: {
          id: `sub_${randomUUID()}`,
          customer: `cus_${randomUUID()}`,
          metadata: { organizationId: firstOrgId },
          items: { data: [{ price: { id: 'price_operator_test' }, current_period_end: null }] },
          status: 'canceled',
          cancel_at_period_end: false,
        },
      },
    } as unknown as Parameters<typeof processStripeEvent>[0];
    const stripeSubscription = billingEvent.data.object as import('stripe').default.Subscription;
    await db()`update public.organization_subscriptions set billing_provider = 'stripe', provider_customer_id = ${String(stripeSubscription.customer)}, provider_subscription_id = ${stripeSubscription.id} where organization_id = ${stripeSubscription.metadata.organizationId!}`;
    const canonical = vi.spyOn(stripeClient().subscriptions, 'list').mockResolvedValue({ data: [billingEvent.data.object], has_more: false } as never);
    const outcome = await processStripeEvent(billingEvent);
    canonical.mockRestore();
    expect(outcome).toBe('processed');
    expect((await listOrganizationAdAccounts(firstOrgId)).filter((account) => account.enabled)).toHaveLength(2);
    const subscription = await db()<Array<{ plan: string; status: string }>>`
      select plan, status from public.organization_subscriptions where organization_id = ${firstOrgId}
    `;
    expect(subscription[0]).toEqual({ plan: 'pro', status: 'canceled' });
    const audit = await db()<Array<{ event: string }>>`
      select event from public.audit_events
      where organization_id = ${firstOrgId} and event = 'subscription_updated'
    `;
    expect(audit).toHaveLength(1);
    delete process.env.STRIPE_OPERATOR_PRICE_ID;
    delete process.env.STRIPE_AGENCY_PRICE_ID;
    resetEnvForTests();
  });

  it('encrypts every provider credential and assembles all provider modules for one tenant', async () => {
    process.env.GOOGLE_ADS_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
    process.env.GOOGLE_ADS_CLIENT_SECRET = 'test-client-secret';
    process.env.APPLE_ADS_CLIENT_ID = 'SEARCHADS.11111111-2222-3333-4444-555555555555';
    process.env.APPLE_ADS_TEAM_ID = 'SEARCHADS.11111111-2222-3333-4444-555555555555';
    process.env.APPLE_ADS_KEY_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    process.env.APPLE_ADS_PRIVATE_KEY = ['-----BEGIN ', `PRIVATE KEY-----\n${'test'.repeat(30)}\n-----END `, 'PRIVATE KEY-----'].join('');
    resetEnvForTests();
    await connectProvider({ organizationId: firstOrgId, userId: firstUserId, provider: 'meta', credential: { accessToken: 'meta-access-token-secret-value' } });
    await connectProvider({ organizationId: firstOrgId, userId: firstUserId, provider: 'tiktok', credential: { accessToken: 'tiktok-access-token-secret', appId: 'tiktok-app', secret: 'tiktok-secret' } });
    await connectProvider({ organizationId: firstOrgId, userId: firstUserId, provider: 'microsoft', credential: { developerToken: 'microsoft-developer-token', clientId: 'microsoft-client', refreshToken: 'microsoft-refresh-token-secret' } });
    await connectProvider({ organizationId: firstOrgId, userId: firstUserId, provider: 'reddit', credential: { clientId: 'reddit-client', clientSecret: 'reddit-client-secret', refreshToken: 'reddit-refresh-token-secret', userAgent: 'adport-cloud-test/1.0' } });
    await connectProvider({ organizationId: firstOrgId, userId: firstUserId, provider: 'apple', credential: { refreshToken: 'apple-refresh-token-secret' } });

    const decrypted = await loadProviderCredentials(firstOrgId);
    expect(decrypted.meta?.accessToken).toBe('meta-access-token-secret-value');
    expect(Object.keys(decrypted).sort()).toEqual(['apple', 'google', 'meta', 'microsoft', 'reddit', 'tiktok']);
    const raw = await db()<Array<{ ciphertext: string }>>`
      select ciphertext from private.provider_credentials where organization_id = ${firstOrgId}
    `;
    expect(raw.map((row) => row.ciphertext).join(' ')).not.toContain('meta-access-token-secret-value');
    expect(raw.map((row) => row.ciphertext).join(' ')).not.toContain('reddit-client-secret');
    expect(raw.map((row) => row.ciphertext).join(' ')).not.toContain('apple-refresh-token-secret');

    const runtime = await createTenantRuntime({ organizationId: firstOrgId, userId: firstUserId, scopes: ['tools:read'] });
    expect(runtime.ctx.providers.list().map((provider) => provider.id).sort()).toEqual(['apple', 'google', 'meta', 'microsoft', 'reddit', 'tiktok']);
  });

  it('persists pending operations and audit events per organization', async () => {
    const principal = { organizationId: firstOrgId, userId: firstUserId, scopes: ['tools:write'] };
    const pending = new PostgresPendingStore(principal);
    const audit = new PostgresAuditStore(principal);
    const id = randomUUID();
    await pending.put({
      id,
      provider: 'google',
      opHash: 'hash',
      op: { tool: 'test', provider: 'google', accountId: '1234567890', kind: 'update', payload: { status: 'PAUSED' } },
      preview: { summary: 'Pause campaign', changes: ['status ENABLED → PAUSED'], coercions: [], budgetDeltas: [], serverValidated: true },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect((await pending.get(id))?.opHash).toBe('hash');
    await audit.append({ event: 'validated', provider: 'google', tool: 'test', accountId: '1234567890', pendingId: id, summary: 'Pause campaign' });
    const events = await db()<Array<{ pendingId: string }>>`
      select pending_id from public.audit_events where organization_id = ${firstOrgId} and pending_id = ${id}
    `;
    expect(events).toHaveLength(1);
    await pending.delete(id);
    expect(await pending.get(id)).toBeUndefined();
  });

  it('keeps the audit history for as long as the plan says, and previews for 30 days on every plan', async () => {
    const paid = Object.values(PLANS).map(plan => [plan.id, 'active', plan.maxRetentionDays] as const);
    try {
      for (const [plan, status, days] of [...paid, ['business', 'unpaid', PLANS.free.maxRetentionDays], ['growth', 'past_due', PLANS.growth.maxRetentionDays]] as const) {
        await db()`update public.organization_subscriptions set plan = ${plan}, status = ${status} where organization_id = ${firstOrgId}`;
        await db()`insert into public.audit_events (organization_id, event, provider, tool, account_id, summary, created_at) values
          (${firstOrgId}, 'note', 'cloud', 'retention_test', '*', 'past', now() - make_interval(days => ${days + 1})),
          (${firstOrgId}, 'note', 'cloud', 'retention_test', '*', 'kept', now() - make_interval(days => ${days - 1}))`;
        await db()`insert into public.pending_operations (id, organization_id, provider, operation_hash, operation, preview, created_at, expires_at, consumed_at)
          select gen_random_uuid(), ${firstOrgId}, 'google', 'retention_test', '{}', jsonb_build_object('age', age), now() - make_interval(days => age + 1), now() - make_interval(days => age), now() - make_interval(days => age)
          from unnest(array[29, 31]) age`;
        await db()`select private.apply_data_retention()`;
        const previews = await db()<Array<{ age: number }>>`
          delete from public.pending_operations where organization_id = ${firstOrgId} and operation_hash = 'retention_test' returning (preview->>'age')::int as age`;
        expect(previews.map(preview => preview.age)).toEqual([29]);
        const kept = await db()<Array<{ summary: string }>>`
          delete from public.audit_events where organization_id = ${firstOrgId} and tool = 'retention_test' returning summary`;
        expect([plan, status, kept.map(event => event.summary)]).toEqual([plan, status, ['kept']]);
      }
    } finally {
      await db()`update public.organization_subscriptions set plan = 'free', status = 'active' where organization_id = ${firstOrgId}`;
    }
  });

  it('administers tenant members and settings atomically with audit events', async () => {
    await db()`update public.organization_subscriptions set plan = 'pro', status = 'active' where organization_id = ${firstOrgId}`;
    const owner = { organizationId: firstOrgId, userId: firstUserId, role: 'owner' as const, scopes: [] };
    await sendMemberInvitation({ actorUserId: firstUserId, scope: 'project', targetId: firstOrgId, email: secondEmail, role: 'member' });
    expect((await listOrganizationMembers(firstOrgId)).map(member => member.userId)).not.toContain(secondUserId);
    const token = deliverInvitation.mock.calls.at(-1)![1];
    await acceptMemberInvitation(token, { email: secondEmail, userId: secondUserId });
    expect((await listOrganizationMembers(firstOrgId)).map((member) => member.userId)).toContain(secondUserId);

    await changeOrganizationMemberRole(owner, secondUserId, 'viewer');
    const changed = await db()<Array<{ role: string }>>`
      select role from public.organization_memberships
      where organization_id = ${firstOrgId} and user_id = ${secondUserId}
    `;
    expect(changed[0]?.role).toBe('viewer');
    await expect(changeOrganizationMemberRole(owner, firstUserId, 'member')).rejects.toThrow('Organization settings');

    const updatedPolicy = { ...DEFAULT_POLICY, protected_accounts: ['protected-123'], pending_ttl_minutes: 8 };
    const opened = await getOrganizationPolicy(firstOrgId);
    await updateOrganizationSettings(owner, updatedPolicy, opened);
    // Someone else who opened the page before must not undo this.
    await expect(updateOrganizationSettings(owner, { ...DEFAULT_POLICY, paused_creation: false }, opened)).rejects.toMatchObject({ status: 409 });
    const settings = await db()<Array<{ policy: typeof updatedPolicy }>>`
      select policy from public.organization_settings where organization_id = ${firstOrgId}
    `;
    expect(settings[0]).toMatchObject({ policy: updatedPolicy });

    await removeOrganizationMember(owner, secondUserId);
    expect((await listOrganizationMembers(firstOrgId)).map((member) => member.userId)).not.toContain(secondUserId);
    const events = await db()<Array<{ event: string }>>`
      select event from public.audit_events
      where organization_id = ${firstOrgId}
        and event in ('member_invited', 'member_role_updated', 'member_removed', 'settings_updated')
      order by id asc
    `;
    expect(events.map((event) => event.event)).toEqual(['member_invited', 'member_role_updated', 'member_role_updated', 'settings_updated', 'member_removed']);
  });

  it('enforces the two-step write contract with tenant-scoped Postgres stores', async () => {
    const principal = { organizationId: firstOrgId, userId: firstUserId, scopes: ['tools:write'] };
    const engine = new PolicyEngine(
      DEFAULT_POLICY,
      new PostgresPendingStore(principal),
      new PostgresAuditStore(principal),
    );
    const { ctx, registry } = await createMockContext({ engine });
    const input = { account_id: 'mock-1', campaign_id: 'c1', status: 'PAUSED' as const };

    const preview = (await registry.call('mock_set_campaign_status', input, ctx)) as {
      status: string;
      pending_operation_id: string;
    };
    expect(preview.status).toBe('pending_validation');
    expect(await new PostgresPendingStore(principal).get(preview.pending_operation_id)).toBeDefined();

    const applied = (await registry.call(
      'mock_set_campaign_status',
      { ...input, pending_operation_id: preview.pending_operation_id },
      ctx,
    )) as { status: string };
    expect(applied.status).toBe('applied');
    expect(await new PostgresPendingStore(principal).get(preview.pending_operation_id)).toBeUndefined();

    const events = await db()<Array<{ event: string }>>`
      select event from public.audit_events
      where organization_id = ${firstOrgId} and pending_id = ${preview.pending_operation_id}
      order by created_at asc
    `;
    expect(events.map((event) => event.event)).toEqual(['validated', 'note', 'applied']);
  });
});
