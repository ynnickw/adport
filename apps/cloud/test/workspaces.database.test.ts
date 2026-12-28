import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, closeDbForTests } from '@/lib/db';
import { createOrganization, createProject, leaveCompany, listOrganizationTeam, listProjectAccess, saveOrganizationMember, removeCompanyMember, updateProject, renameCompany, saveSetupWorkspaceNames } from '@/lib/organizations/workspaces';
import { changeOrganizationMemberRole, listOrganizationMembers, removeOrganizationMember } from '@/lib/organizations/tenant-admin';
import { resolveMembership, createApiKey, authenticateApiKey, upsertGoogleConnection, setOrganizationAdAccountEnabled, PostgresPendingStore, listConnections } from '@/lib/repository';
import { stageAccountSelection } from '@/lib/connections/account-selection';
import { getOrganizationEntitlement, applyPlanToPrincipal } from '@/lib/billing/plans';
import { registerMcpOAuthClient, createMcpAuthorizationCode, exchangeMcpAuthorizationCode, exchangeMcpRefreshToken, authenticateMcpOAuthAccessToken, disconnectMcpOAuthGrant, listMcpOAuthGrants } from '@/lib/mcp/oauth-repository';
import { mcpResourceUrl, pkceChallenge } from '@/lib/mcp/oauth';
import { processStripeEvent, stripeClient } from '@/lib/billing/billing';
import { resetEnvForTests } from '@/lib/env';
import { getOrganizationUsage } from '@/lib/billing/usage';
import { findInviteProfiles } from '@/lib/organizations/member-profiles.server';
import { readProfilePhoto, updateProfile } from '@/lib/auth/profile';
import { getOnboardingState } from '@/lib/organizations/onboarding';
import { sendMemberInvitation } from '@/lib/organizations/member-invitations';

const describeDatabase = process.env.ADPORT_RUN_DATABASE_TESTS === '1' ? describe : describe.skip;

describeDatabase('company organizations and isolated projects', () => {
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const users: string[] = [];
  const emails: string[] = [];
  const clientAvatar = 'https://avatars.githubusercontent.com/u/100';
  let owner: string;
  let client: string;
  let outsider: string;
  let clientToken: string;
  let company: string;
  let firstProject: string;
  let secondProject: string;
  let oauthClientId: string;
  let grant: Awaited<ReturnType<typeof exchangeMcpAuthorizationCode>>;
  const verifier = 'v'.repeat(64);
  const redirectUri = 'http://127.0.0.1:45895/callback';

  beforeAll(async () => {
    for (const label of ['owner', 'client', 'outsider']) {
      const email = `agency-${label}-${randomUUID()}@example.test`;
      const created = await admin.auth.admin.createUser({
        email, password: 'Local-Agency-Test-Passw0rd!', email_confirm: true,
        user_metadata: {
          full_name: `Agency fixture ${label}`,
          ...(label === 'client' ? { avatar_url: clientAvatar } : {}),
          ...(label === 'outsider' ? { picture: 'https://images.example.test/outsider.png' } : {}),
        },
      });
      if (created.error || !created.data.user) throw created.error ?? new Error('Local user creation failed');
      users.push(created.data.user.id);
      emails.push(email);
      if (label === 'client') {
        const signedIn = await createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!).auth.signInWithPassword({ email, password: 'Local-Agency-Test-Passw0rd!' });
        if (signedIn.error || !signedIn.data.session) throw signedIn.error ?? new Error('Local sign in failed');
        clientToken = signedIn.data.session.access_token;
      }
    }
    owner = users[0]!; client = users[1]!; outsider = users[2]!;
    company = (await resolveMembership(owner)).organizationId;
    await db()`update public.organization_subscriptions set plan = 'business', status = 'active' where organization_id = ${company}`;
    firstProject = await createProject(owner, company, 'Client Alpha');
    secondProject = await createProject(owner, company, 'Client Beta');
  });

  afterAll(async () => {
    if (oauthClientId) await db()`delete from private.mcp_oauth_clients where client_id = ${oauthClientId}`;
    if (users.length) {
      await db()`delete from public.organizations where created_by in ${db()(users)} and id <> organization_group_id`;
      await db()`delete from public.organizations where created_by in ${db()(users)}`;
      for (const user of users) await admin.auth.admin.deleteUser(user);
    }
    await closeDbForTests();
  });

  it('preserves the original tenant ID and inherits one subscription across isolated projects', async () => {
    const roots = await db()<Array<{ defaultProjectId: string }>>`select default_project_id from public.organization_groups where id = ${company}`;
    expect(roots[0]?.defaultProjectId).toBe(company);
    expect((await resolveMembership(owner, firstProject)).role).toBe('owner');
    expect((await getOrganizationEntitlement(secondProject)).plan.id).toBe('business');
    expect((await getOrganizationEntitlement(secondProject)).billingOrganizationId).toBe(company);
    const separate = await createOrganization(owner, 'Independent company');
    expect((await getOrganizationEntitlement(separate)).plan.id).toBe('free');
    await expect(createProject(outsider, company, 'Unauthorized project')).rejects.toThrow('owner or admin');
  });

  it('uses neutral signup names and saves both first workspace names with setup progress', async () => {
    expect((await listProjectAccess(owner)).find(project => project.id === company)).toMatchObject({
      name: 'General', organizationName: 'My organization',
    });
    expect((await getOnboardingState(company)).currentStep).toBe('welcome');
    const names = { organizationName: 'Fixture Studio', projectName: 'Growth', advance: true };
    await expect(saveSetupWorkspaceNames(outsider, company, names)).rejects.toThrow('owner or admin');
    await expect(saveSetupWorkspaceNames(owner, firstProject, names)).rejects.toThrow('Only the first project');
    await saveSetupWorkspaceNames(owner, company, names);
    expect((await listProjectAccess(owner)).find(project => project.id === company)).toMatchObject({
      name: 'Growth', organizationName: 'Fixture Studio',
    });
    expect((await getOnboardingState(company)).currentStep).toBe('connect');
    await db()`update public.organization_onboarding set current_step = 'agent' where organization_id = ${company}`;
    await saveSetupWorkspaceNames(owner, company, { ...names, projectName: 'Paid media' });
    expect((await getOnboardingState(company)).currentStep).toBe('agent');
  });

  it('creates a single workspace when a self-serve signup confirms its email', async () => {
    const email = `self-serve-${randomUUID()}@example.test`;
    const password = 'Local-Agency-Test-Passw0rd!';
    const link = await admin.auth.admin.generateLink({ type: 'signup', email, password });
    if (link.error) throw link.error;
    const userId = link.data.user.id;
    users.push(userId);
    expect(await listProjectAccess(userId)).toEqual([]);

    const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } });
    const confirmed = await client.auth.verifyOtp({ type: 'signup', token_hash: link.data.properties.hashed_token });
    expect(confirmed.error).toBeNull();
    expect(confirmed.data.user?.id).toBe(userId);
    const projects = await listProjectAccess(userId);
    expect(projects).toMatchObject([{ name: 'General', organizationName: 'My organization', role: 'owner' }]);
    expect(await getOnboardingState(projects[0]!.id)).toMatchObject({ currentStep: 'welcome' });
    expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
    expect(await listProjectAccess(userId)).toEqual(projects);
  });

  it('limits client members to explicitly selected projects in both backend and RLS reads', async () => {
    await saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: client, role: 'viewer', projectIds: [firstProject] });
    const access = await listProjectAccess(client);
    expect(access.some(project => project.id === firstProject)).toBe(true);
    expect(access.some(project => project.id === secondProject)).toBe(false);
    await expect(resolveMembership(client, secondProject)).rejects.toThrow('access');
    await expect(saveOrganizationMember({ actorUserId: client, organizationId: company, userId: client, role: 'owner', projectIds: [] })).rejects.toThrow('owner or admin');
    const restricted = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
      global: { headers: { authorization: `Bearer ${clientToken}` } }, auth: { persistSession: false },
    });
    const visible = await restricted.from('organizations').select('id').in('id', [firstProject, secondProject, company]);
    expect(visible.error).toBeNull();
    expect(visible.data).toEqual([{ id: firstProject }]);
    for (const author of [owner, client]) {
      await db()`insert into public.feedback (organization_id, created_by, subject, message)
        values (${firstProject}, ${author}, 'Fixture question', 'A support message from one author.')`;
    }
    const messages = await restricted.from('feedback').select('created_by').eq('organization_id', firstProject);
    expect(messages.error).toBeNull();
    expect(messages.data).toEqual([{ created_by: client }]);
    const forged = await restricted.from('organization_group_memberships').insert({ organization_group_id: company, user_id: outsider, role: 'owner' });
    expect(forged.error).not.toBeNull();
    const principal = await applyPlanToPrincipal({ organizationId: firstProject, userId: client, scopes: ['tools:read', 'tools:write'] });
    expect(principal.scopes).toEqual(['tools:read']);
  });

  it('lets organization admins manage assigned teammates without escalating access', async () => {
    await saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: client, role: 'admin', projectIds: [] });
    try {
      expect((await resolveMembership(client, secondProject)).role).toBe('admin');
      await renameCompany(client, company, 'Company growth team');
      await saveOrganizationMember({ actorUserId: client, organizationId: company, userId: outsider, role: 'viewer', projectIds: [firstProject] });
      expect((await listProjectAccess(outsider)).filter(project => project.organizationId === company).map(project => project.id)).toEqual([firstProject]);
      await expect(saveOrganizationMember({ actorUserId: client, organizationId: company, userId: outsider, role: 'admin', projectIds: [] })).rejects.toThrow('Only an owner');
      await expect(removeCompanyMember(client, company, owner)).rejects.toThrow('Only an owner');
      const team = await listOrganizationMembers(firstProject);
      expect(team.find(member => member.userId === owner)).toMatchObject({ role: 'owner', inheritedFromOrganization: true });
      expect(team.find(member => member.userId === client)).toMatchObject({ role: 'admin', inheritedFromOrganization: true });
      expect(team.find(member => member.userId === outsider)).toMatchObject({ role: 'viewer', inheritedFromOrganization: false });
      await expect(removeOrganizationMember({ organizationId: firstProject, userId: owner, role: 'owner', scopes: [] }, client)).rejects.toThrow('Organization settings');
    } finally {
      await saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: client, role: 'viewer', projectIds: [firstProject] });
      await removeCompanyMember(owner, company, outsider);
    }
    await expect(resolveMembership(client, secondProject)).rejects.toThrow('access');
  });

  it('finds profiles within the visible team or by exact email and keeps existing access intact', async () => {
    expect(await findInviteProfiles(owner, company, 'organization', 'fixture client')).toEqual([{
      displayName: 'Agency fixture client', email: emails[1], avatarUrl: clientAvatar, alreadyHasAccess: true,
    }]);
    expect(await findInviteProfiles(owner, secondProject, 'project', 'fixture client')).toMatchObject([{
      email: emails[1], alreadyHasAccess: false,
    }]);
    expect(await findInviteProfiles(owner, firstProject, 'project', 'fixture owner')).toMatchObject([{
      email: emails[0], alreadyHasAccess: true,
    }]);
    expect(await findInviteProfiles(owner, company, 'organization', 'fixture outsider')).toEqual([]);
    expect(await findInviteProfiles(owner, company, 'organization', emails[2]!.toUpperCase())).toMatchObject([{
      email: emails[2], avatarUrl: null, alreadyHasAccess: false,
    }]);
    expect(await findInviteProfiles(client, firstProject, 'project', emails[2]!)).toEqual([]);
    expect(await findInviteProfiles(outsider, company, 'organization', emails[1]!)).toEqual([]);
    expect((await listOrganizationTeam(owner, company)).find(member => member.userId === client)?.avatarUrl).toBe(clientAvatar);
    expect((await listOrganizationMembers(firstProject)).find(member => member.userId === client)?.avatarUrl).toBe(clientAvatar);
    await expect(sendMemberInvitation({
      actorUserId: owner, scope: 'organization', targetId: company, email: emails[1]!, role: 'member', projectIds: [secondProject],
    })).rejects.toThrow('already has access');
    expect((await resolveMembership(client, firstProject)).role).toBe('viewer');
    await expect(resolveMembership(client, secondProject)).rejects.toThrow('access');
    try {
      await saveOrganizationMember({
        actorUserId: owner, organizationId: company, userId: outsider, role: 'viewer', projectIds: [secondProject],
      });
      expect((await resolveMembership(outsider, secondProject)).role).toBe('viewer');
      await db()`update public.organization_memberships set role = 'admin'
        where organization_id = ${firstProject} and user_id = ${client}`;
      expect(await findInviteProfiles(client, firstProject, 'project', 'fixture owner')).toMatchObject([{
        email: emails[0], alreadyHasAccess: true,
      }]);
      expect(await findInviteProfiles(client, firstProject, 'project', 'fixture outsider')).toEqual([]);
    } finally {
      await db()`update public.organization_memberships set role = 'viewer'
        where organization_id = ${firstProject} and user_id = ${client}`;
      await removeCompanyMember(owner, company, outsider);
    }
  });

  it('shows an uploaded thumbnail in both team directories and retires it when removed', async () => {
    const bytes = await sharp({ create: { width: 250, height: 180, channels: 3, background: '#194f62' } }).png().toBuffer();
    const file = new File([new Uint8Array(bytes)], 'profile.png', { type: 'image/png' });
    const profile = await updateProfile(client, 'Updated fixture name', file);
    expect(profile.avatarUrl).toMatch(/^\/api\/profile\/photo\//);
    const imageId = profile.avatarUrl!.split('/').at(-1)!;
    expect(await sharp(await readProfilePhoto(imageId)).metadata()).toMatchObject({ format: 'webp', width: 192, height: 192 });
    const identity = { displayName: 'Updated fixture name', avatarUrl: profile.avatarUrl };
    expect((await listOrganizationTeam(owner, company)).find(member => member.userId === client)).toMatchObject(identity);
    expect((await listOrganizationMembers(firstProject)).find(member => member.userId === client)).toMatchObject(identity);
    expect(await findInviteProfiles(owner, firstProject, 'project', 'Updated fixture name')).toMatchObject([identity]);
    expect(await updateProfile(client, 'Updated fixture name', null)).toEqual({ displayName: 'Updated fixture name', avatarUrl: null });
    await expect(readProfilePhoto(imageId)).rejects.toThrow('Profile photo not found');
  });

  it('keeps credentials, approval tokens and OAuth grants bound to a single project', async () => {
    await upsertGoogleConnection({ organizationId: firstProject, userId: owner, refreshToken: 'local-alpha-test-token', accessibleCustomerIds: ['alpha'] });
    await upsertGoogleConnection({ organizationId: secondProject, userId: owner, refreshToken: 'local-beta-test-token', accessibleCustomerIds: ['beta'] });
    const id = randomUUID();
    const pending = new PostgresPendingStore({ organizationId: firstProject, userId: owner, scopes: [] });
    await pending.put({ id, provider: 'google', opHash: 'alpha-hash', op: { tool: 'test', provider: 'google', accountId: 'alpha', kind: 'update', payload: { status: 'PAUSED' } },
      preview: { summary: 'Pause Alpha campaign', changes: [], coercions: [], budgetDeltas: [], serverValidated: true }, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() });
    expect(await new PostgresPendingStore({ organizationId: secondProject, userId: owner, scopes: [] }).get(id)).toBeUndefined();
    const oauthClient = await registerMcpOAuthClient({ clientName: 'Agency project test', redirectUris: [redirectUri], grantTypes: ['authorization_code', 'refresh_token'], responseTypes: ['code'], tokenEndpointAuthMethod: 'none' });
    oauthClientId = oauthClient.clientId;
    const code = await createMcpAuthorizationCode({ organizationId: firstProject, userId: client, role: 'viewer', scopes: ['tools:read'] }, {
      clientId: oauthClientId, clientName: 'Agency project test', redirectUri, scopes: ['tools:read'], codeChallenge: pkceChallenge(verifier), resource: mcpResourceUrl(), state: 'agency-test',
    });
    grant = await exchangeMcpAuthorizationCode({ clientId: oauthClientId, code, codeVerifier: verifier, redirectUri, resource: mcpResourceUrl() });
    expect((await authenticateMcpOAuthAccessToken(grant.accessToken))?.organizationId).toBe(firstProject);
    await saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: client, role: 'viewer', projectIds: [secondProject] });
    expect(await authenticateMcpOAuthAccessToken(grant.accessToken)).toBeUndefined();
    await expect(exchangeMcpRefreshToken({ clientId: oauthClientId, refreshToken: grant.refreshToken, resource: mcpResourceUrl() })).rejects.toThrow('revoked');
    await saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: client, role: 'viewer', projectIds: [firstProject] });
    expect(await authenticateMcpOAuthAccessToken(grant.accessToken)).toBeUndefined();
    await saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: client, role: 'viewer', projectIds: [secondProject] });
  });

  it('detects expired or differently bound account selections without exposing the snapshot', async () => {
    const [connection] = await db()<Array<{ id: string }>>`select id from public.connections where organization_id = ${firstProject} and provider = 'google'`;
    const selectionId = randomUUID();
    await db()`update public.connections set account_selection_id = ${selectionId} where id = ${connection!.id}`;
    try {
      await stageAccountSelection({ principal: { organizationId: firstProject, userId: owner, role: 'owner', scopes: [] }, id: selectionId, connectionId: connection!.id, provider: 'google', accounts: [], returnPath: '/dashboard/accounts' });
      expect((await listConnections(firstProject, owner))[0]?.accountSelectionUnavailable).toBe(false);
      expect((await listConnections(firstProject, client))[0]?.accountSelectionUnavailable).toBe(true);
      await db()`update private.provider_account_selections set expires_at = now() - interval '1 minute' where id = ${selectionId}`;
      expect((await listConnections(firstProject, owner))[0]?.accountSelectionUnavailable).toBe(true);
    } finally {
      await db()`update public.connections set account_selection_id = null where id = ${connection!.id}`;
      await db()`delete from private.provider_account_selections where id = ${selectionId}`;
    }
  });

  it('serializes account activation across projects and enforces organization-wide seats', async () => {
    await db()`update public.organization_subscriptions set plan = 'pro' where organization_id = ${company}`;
    await saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: client, role: 'member', projectIds: [firstProject] });
    await expect(saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: outsider, role: 'member', projectIds: [firstProject] })).rejects.toThrow('editing-member limit');
    await saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: outsider, role: 'viewer', projectIds: [firstProject] });
    for (const projectId of [firstProject, secondProject]) {
      const connections = await db()<Array<{ id: string }>>`select id from public.connections where organization_id = ${projectId} and provider = 'google'`;
      for (let i = 0; i < 3; i++) await db()`insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name)
        values (${projectId}, ${connections[0]!.id}, 'google', ${`account-${i}`}, ${`Account ${i}`})`;
    }
    const enable = (projectId: string, i: number) => setOrganizationAdAccountEnabled({ principal: { organizationId: projectId, userId: owner, role: 'owner', scopes: [] }, provider: 'google', accountId: `account-${i}`, enabled: true, maxActiveAccounts: 5, currentPlan: 'Operator', recommendedPlan: 'growth' });
    await enable(firstProject, 0); await enable(firstProject, 1); await enable(firstProject, 2); await enable(secondProject, 0);
    const concurrent = await Promise.allSettled([enable(secondProject, 1), enable(secondProject, 2)]);
    expect(concurrent.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(concurrent.filter(result => result.status === 'rejected')).toHaveLength(1);
    const enabled = await db()<Array<{ count: number }>>`select count(*)::int as count from public.organization_ad_accounts where organization_id in ${db()([firstProject, secondProject])} and enabled`;
    expect(enabled[0]?.count).toBe(5);
    const inactive = await db()<Array<{ organizationId: string; accountId: string }>>`select organization_id, account_id
      from public.organization_ad_accounts where organization_id in ${db()([firstProject, secondProject])} and not enabled limit 1`;
    await expect(db()`update public.organization_ad_accounts set enabled = true
      where organization_id = ${inactive[0]!.organizationId} and account_id = ${inactive[0]!.accountId}`).rejects.toThrow('Organization active account limit');
  });

  it('shows the same organization usage from each client project and excludes another business', async () => {
    const separate = await createOrganization(outsider, 'Usage other business');
    await upsertGoogleConnection({ organizationId: separate, userId: outsider, refreshToken: 'local-usage-only', accessibleCustomerIds: ['other-business'] });
    const [connection] = await db()<Array<{ id: string }>>`select id from public.connections where organization_id = ${separate} and provider = 'google'`;
    await db()`insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, enabled)
      values (${separate}, ${connection!.id}, 'google', 'other-business', 'Other business account', true)`;
    expect(await getOrganizationUsage(firstProject)).toEqual({ alerts: 0, scheduledReports: 0, enabledAccounts: 5, editingMembers: 2, projects: 3, viewers: 1 });
    expect(await getOrganizationUsage(secondProject)).toEqual(await getOrganizationUsage(firstProject));
    expect(await getOrganizationUsage(separate)).toEqual({ alerts: 0, scheduledReports: 0, enabledAccounts: 1, editingMembers: 1, projects: 1, viewers: 0 });
  });

  it('downscales the shared account allowance across every project on cancellation', async () => {
    process.env.STRIPE_OPERATOR_PRICE_ID = 'price_agency_local_operator';
    resetEnvForTests();
    const billingEvent = { id: `evt_local_${randomUUID()}`, type: 'customer.subscription.deleted', data: { object: {
      id: `sub_local_${randomUUID()}`, customer: `cus_local_${randomUUID()}`, metadata: { organizationId: company },
      items: { data: [{ price: { id: 'price_agency_local_operator' } }] }, status: 'canceled', cancel_at_period_end: false,
    } } } as unknown as Parameters<typeof processStripeEvent>[0];
    const subscription = billingEvent.data.object as import('stripe').default.Subscription;
    await db()`update public.organization_subscriptions set billing_provider = 'stripe', provider_customer_id = ${String(subscription.customer)}, provider_subscription_id = ${subscription.id} where organization_id = ${subscription.metadata.organizationId!}`;
    const canonical = vi.spyOn(stripeClient().subscriptions, 'list').mockResolvedValue({ data: [billingEvent.data.object], has_more: false } as never);
    await processStripeEvent(billingEvent);
    canonical.mockRestore();
    const enabled = await db()<Array<{ count: number }>>`select count(*)::int as count from public.organization_ad_accounts where organization_id in ${db()([firstProject, secondProject])} and enabled`;
    expect(enabled[0]?.count).toBe(2);
    expect((await getOrganizationEntitlement(secondProject)).plan.id).toBe('free');
    delete process.env.STRIPE_OPERATOR_PRICE_ID;
    resetEnvForTests();
  });

  it('suspends archived project keys and prevents default-project archival', async () => {
    const key = await createApiKey({ organizationId: firstProject, userId: owner, name: 'Local archive test', scopes: ['tools:read'] });
    expect(await authenticateApiKey(key.key)).toBeDefined();
    await updateProject(owner, firstProject, { archived: true });
    expect(await authenticateApiKey(key.key)).toBeUndefined();
    await expect(resolveMembership(owner, firstProject)).rejects.toThrow('access');
    await expect(updateProject(owner, company, { archived: true })).rejects.toThrow('default project');
    await updateProject(owner, firstProject, { archived: false });
    expect(await authenticateApiKey(key.key)).toBeDefined();
  });

  it('protects the last organization owner and removes all project grants for departing clients', async () => {
    await expect(saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: owner, role: 'member', projectIds: [firstProject] })).rejects.toThrow('last organization owner');
    await removeCompanyMember(owner, company, client);
    expect((await listProjectAccess(client)).some(project => project.organizationId === company)).toBe(false);
    expect(await authenticateMcpOAuthAccessToken(grant.accessToken)).toBeUndefined();
    await expect(removeCompanyMember(owner, company, owner)).rejects.toThrow('last organization owner');
  });

  it('permanently revokes project OAuth grants on removal without affecting another project', async () => {
    await saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: client, role: 'viewer', projectIds: [firstProject, secondProject] });
    const authorization = {
      clientId: oauthClientId, clientName: 'Agency project test', redirectUri, scopes: ['tools:read' as const],
      codeChallenge: pkceChallenge(verifier), resource: mcpResourceUrl(), state: 'project-removal-test',
    };
    const principal = { organizationId: firstProject, userId: client, role: 'viewer' as const, scopes: ['tools:read'] };
    const exchange = (code: string) => exchangeMcpAuthorizationCode({ clientId: oauthClientId, code, codeVerifier: verifier, redirectUri, resource: mcpResourceUrl() });
    const removedGrant = await exchange(await createMcpAuthorizationCode(principal, authorization));
    const otherGrant = await exchange(await createMcpAuthorizationCode({ ...principal, organizationId: secondProject }, authorization));
    const pendingCode = await createMcpAuthorizationCode(principal, authorization);

    await removeOrganizationMember({ organizationId: firstProject, userId: owner, role: 'owner', scopes: [] }, client);
    expect(await authenticateMcpOAuthAccessToken(removedGrant.accessToken)).toBeUndefined();
    expect(await authenticateMcpOAuthAccessToken(otherGrant.accessToken)).toBeDefined();
    expect((await resolveMembership(client, secondProject)).role).toBe('viewer');

    await saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: client, role: 'viewer', projectIds: [firstProject, secondProject] });
    expect(await authenticateMcpOAuthAccessToken(removedGrant.accessToken)).toBeUndefined();
    await expect(exchangeMcpRefreshToken({ clientId: oauthClientId, refreshToken: removedGrant.refreshToken, resource: mcpResourceUrl() })).rejects.toThrow('revoked');
    await expect(exchange(pendingCode)).rejects.toThrow();
    expect(await authenticateMcpOAuthAccessToken(otherGrant.accessToken)).toBeDefined();
  });

  it('handles more simultaneous team edits than the database pool without waiting for a second connection', async () => {
    await db()`update public.organization_subscriptions set plan = 'pro', status = 'active' where organization_id = ${company}`;
    await Promise.all(Array.from({ length: 12 }, () => saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: client, role: 'viewer', projectIds: [secondProject] })));
    expect((await resolveMembership(client, secondProject)).role).toBe('viewer');
  });

  it('serializes concurrent owner demotions so an organization always retains an owner', async () => {
    await db()`update public.organization_subscriptions set plan = 'pro', status = 'active' where organization_id = ${company}`;
    await saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: client, role: 'owner', projectIds: [] });
    const results = await Promise.allSettled([
      saveOrganizationMember({ actorUserId: owner, organizationId: company, userId: owner, role: 'member', projectIds: [firstProject] }),
      saveOrganizationMember({ actorUserId: client, organizationId: company, userId: client, role: 'member', projectIds: [secondProject] }),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const owners = await db()<Array<{ count: number }>>`select count(*)::int as count from public.organization_group_memberships
      where organization_group_id = ${company} and role = 'owner'`;
    expect(owners[0]?.count).toBe(1);
  });

  it('lets a viewer leave and permanently revokes only their affected personal grants', async () => {
    const organization = await createOrganization(owner, 'Departing viewer fixture');
    const project = await createProject(owner, organization, 'Departing viewer project');
    const personal = await createOrganization(client, 'Retained viewer fixture');
    const invite = () => saveOrganizationMember({ actorUserId: owner, organizationId: organization, userId: client, role: 'viewer', projectIds: [project] });
    await invite();
    const authorization = {
      clientId: oauthClientId, clientName: 'Departure test', redirectUri, scopes: ['tools:read' as const],
      codeChallenge: pkceChallenge(verifier), resource: mcpResourceUrl(), state: 'organization-departure-test',
    };
    const exchange = (code: string) => exchangeMcpAuthorizationCode({ clientId: oauthClientId, code, codeVerifier: verifier, redirectUri, resource: mcpResourceUrl() });
    const principal = { organizationId: project, userId: client, role: 'viewer' as const, scopes: ['tools:read'] };
    const departingProject = await exchange(await createMcpAuthorizationCode(principal, authorization));
    const departingOrganization = await exchange(await createMcpAuthorizationCode(principal, authorization, organization));
    const bundled = await exchange(await createMcpAuthorizationCode(principal, authorization, {
      organizationIds: [personal, organization], selection: { profile: 'reporting', providers: null },
    }));
    const personalGrant = await exchange(await createMcpAuthorizationCode({ ...principal, organizationId: personal }, authorization));
    const pendingCode = await createMcpAuthorizationCode(principal, authorization);
    await expect(leaveCompany(outsider, organization)).rejects.toThrow('not a member');
    expect(await leaveCompany(client, organization)).toEqual(expect.arrayContaining([organization, project]));
    expect((await listProjectAccess(client)).map(access => access.id)).toContain(personal);
    await expect(resolveMembership(client, project)).rejects.toThrow('access');
    expect((await resolveMembership(owner, project)).role).toBe('owner');
    expect(await db()`select 1 from public.audit_events where organization_id = ${organization}
      and actor_user_id = ${client} and tool = 'organization_leave'`).toHaveLength(1);

    await invite(); // Rejoining must not resurrect credentials from before departure.
    for (const old of [departingProject, departingOrganization, bundled]) {
      expect(await authenticateMcpOAuthAccessToken(old.accessToken)).toBeUndefined();
      await expect(exchangeMcpRefreshToken({ clientId: oauthClientId, refreshToken: old.refreshToken, resource: mcpResourceUrl() })).rejects.toThrow('revoked');
    }
    await expect(exchange(pendingCode)).rejects.toThrow();
    expect(await authenticateMcpOAuthAccessToken(personalGrant.accessToken)).toMatchObject({ organizationId: personal });
  });

  it('allows one of two owners to leave, even when both try at the same time', async () => {
    const organization = await createOrganization(owner, 'Concurrent departures fixture');
    await db()`update public.organization_subscriptions set plan = 'pro', status = 'active' where organization_id = ${organization}`;
    await saveOrganizationMember({ actorUserId: owner, organizationId: organization, userId: client, role: 'owner', projectIds: [] });
    const results = await Promise.allSettled([leaveCompany(owner, organization), leaveCompany(client, organization)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { message: expect.stringContaining('last organization owner') } });
    const owners = await db()`select user_id from public.organization_group_memberships where organization_group_id = ${organization} and role = 'owner'`;
    expect(owners).toHaveLength(1);
  });

  describe('people with different access in each project', () => {
    let organization: string;
    let alpha: string;
    let beta: string;
    let gamma: string;
    const save = (actorUserId: string, userId: string, role: 'admin' | 'member' | 'viewer', projectIds: string[]) =>
      saveOrganizationMember({ actorUserId, organizationId: organization, userId, role, projectIds, existingOnly: true });
    const setRole = (project: string, userId: string, role: 'admin' | 'member' | 'viewer') =>
      changeOrganizationMemberRole({ organizationId: project, userId: owner, role: 'owner', scopes: [] }, userId, role);
    const projectRoles = async (userId: string) => (await listOrganizationTeam(owner, organization)).find(member => member.userId === userId)!.projectRoles;
    const revokedKeys = async (project: string) => (await db()<Array<{ actorUserId: string }>>`select actor_user_id from public.audit_events
      where organization_id = ${project} and event = 'api_key_revoked'`).map(row => row.actorUserId);

    beforeAll(async () => {
      organization = await createOrganization(owner, 'Mixed access fixture');
      await db()`update public.organization_subscriptions set plan = 'business', status = 'active' where organization_id = ${organization}`;
      alpha = await createProject(owner, organization, 'Mixed Alpha');
      beta = await createProject(owner, organization, 'Mixed Beta');
      gamma = await createProject(owner, organization, 'Mixed Gamma');
      await saveOrganizationMember({ actorUserId: owner, organizationId: organization, userId: client, role: 'member', projectIds: [alpha, beta] });
      await saveOrganizationMember({ actorUserId: owner, organizationId: organization, userId: outsider, role: 'admin', projectIds: [] });
    });

    it('keeps each project role when only the project list changes', async () => {
      await setRole(beta, client, 'viewer');
      await save(owner, client, 'member', [alpha, beta, gamma]);
      expect(await projectRoles(client)).toEqual({ [alpha]: 'member', [beta]: 'viewer', [gamma]: 'member' });
      await save(owner, client, 'viewer', [alpha, beta]);
      expect(await projectRoles(client)).toEqual({ [alpha]: 'viewer', [beta]: 'viewer' });
      await save(owner, client, 'member', [alpha, beta]);
      expect(await projectRoles(client)).toEqual({ [alpha]: 'member', [beta]: 'member' });
    });

    it('keeps the role in an archived project until the organization role changes', async () => {
      await save(owner, client, 'member', [alpha, beta, gamma]);
      await updateProject(owner, gamma, { archived: true });
      await save(owner, client, 'member', [alpha, beta]);
      await updateProject(owner, gamma, { archived: false });
      expect(await projectRoles(client)).toEqual({ [alpha]: 'member', [beta]: 'member', [gamma]: 'member' });
    });

    it('lets only owners change or remove a project admin', async () => {
      await setRole(alpha, client, 'admin');
      await save(outsider, client, 'member', [alpha, beta]);
      expect(await projectRoles(client)).toEqual({ [alpha]: 'admin', [beta]: 'member' });
      await expect(save(outsider, client, 'member', [beta])).rejects.toThrow('Only an owner');
      await expect(save(outsider, client, 'viewer', [alpha, beta])).rejects.toThrow('Only an owner');
      expect(await projectRoles(client)).toEqual({ [alpha]: 'admin', [beta]: 'member' });
    });

    it('revokes API keys once their creator no longer manages the project', async () => {
      const create = (project: string, userId: string) => createApiKey({ organizationId: project, userId, name: 'Creator access test', scopes: ['tools:read'] });
      const demoted = await create(alpha, client);
      const kept = await create(alpha, owner);
      await setRole(alpha, client, 'member');
      expect(await authenticateApiKey(demoted.key)).toBeUndefined();
      expect(await authenticateApiKey(kept.key)).toBeDefined();
      expect(await revokedKeys(alpha)).toEqual([owner]);

      await setRole(alpha, client, 'admin');
      const removed = await create(alpha, client);
      await removeOrganizationMember({ organizationId: alpha, userId: owner, role: 'owner', scopes: [] }, client);
      expect(await authenticateApiKey(removed.key)).toBeUndefined();

      // Demoting an organization admin ends their keys in every project.
      const alphaKey = await create(alpha, outsider);
      const betaKey = await create(beta, outsider);
      await save(owner, outsider, 'member', [alpha, beta]);
      expect(await authenticateApiKey(alphaKey.key)).toBeUndefined();
      expect(await authenticateApiKey(betaKey.key)).toBeUndefined();
      await save(owner, outsider, 'admin', []);
      const leaving = await create(gamma, outsider);
      const archivedKey = await create(beta, outsider);
      await updateProject(owner, beta, { archived: true });
      await save(owner, outsider, 'admin', []);
      await updateProject(owner, beta, { archived: false });
      expect(await authenticateApiKey(archivedKey.key)).toBeDefined();
      await leaveCompany(outsider, organization);
      expect(await authenticateApiKey(leaving.key)).toBeUndefined();
      expect(await authenticateApiKey(archivedKey.key)).toBeUndefined();
      expect(await authenticateApiKey(kept.key)).toBeDefined();
    });

    it('does not let a signed-in project admin change settings around the application', async () => {
      await save(owner, client, 'member', [alpha]);
      await setRole(alpha, client, 'admin');
      const browser = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
        global: { headers: { authorization: `Bearer ${clientToken}` } }, auth: { persistSession: false },
      });
      const before = await db()`select policy, data_retention_days from public.organization_settings where organization_id = ${alpha}`;
      const changed = await browser.from('organization_settings').update({ data_retention_days: 3650, policy: {} }).eq('organization_id', alpha);
      expect(changed.error?.code).toBe('42501');
      expect((await browser.from('organization_settings').select('organization_id').eq('organization_id', alpha)).data).toHaveLength(1);
      expect(await db()`select policy, data_retention_days from public.organization_settings where organization_id = ${alpha}`).toEqual(before);
    });

    it('ends only the chosen assistant connection, within what the person manages', async () => {
      await saveOrganizationMember({ actorUserId: owner, organizationId: organization, userId: outsider, role: 'viewer', projectIds: [alpha, beta] });
      await saveOrganizationMember({ actorUserId: owner, organizationId: organization, userId: client, role: 'member', projectIds: [alpha, beta] });
      await setRole(alpha, client, 'admin');
      const personal = await createOrganization(outsider, 'Disconnect fixture');
      const authorization = {
        clientId: oauthClientId, clientName: 'Disconnect test', redirectUri, scopes: ['tools:read' as const],
        codeChallenge: pkceChallenge(verifier), resource: mcpResourceUrl(), state: 'disconnect-test',
      };
      const viewer = { organizationId: alpha, userId: outsider, role: 'viewer' as const, scopes: ['tools:read'] };
      const exchange = (code: string) => exchangeMcpAuthorizationCode({ clientId: oauthClientId, code, codeVerifier: verifier, redirectUri, resource: mcpResourceUrl() });
      const authorize = async (project: string, target?: Parameters<typeof createMcpAuthorizationCode>[2]) =>
        exchange(await createMcpAuthorizationCode({ ...viewer, organizationId: project }, authorization, target));
      const single = await authorize(alpha);
      const sibling = await authorize(beta);
      const wide = await authorize(alpha, organization);
      const bundled = await authorize(alpha, { organizationIds: [personal, organization], selection: { profile: 'reporting', providers: null } });
      const pendingCode = await createMcpAuthorizationCode(viewer, authorization);
      const bundledGrant = (await listMcpOAuthGrants(alpha, outsider)).find(grant => grant.organizationGrantId && grant.userId === outsider && grant.status === 'active')!;
      expect(bundledGrant.userName).toBe('Agency fixture outsider');
      const connection = { clientId: oauthClientId, userId: outsider, resource: mcpResourceUrl(), organizationGroupId: null as string | null, organizationGrantId: null as string | null };
      const admin = { organizationId: alpha, userId: client, role: 'admin' as const, scopes: [] };
      const works = async (grant: { accessToken: string }) => Boolean(await authenticateMcpOAuthAccessToken(grant.accessToken));

      await expect(disconnectMcpOAuthGrant({ ...admin, organizationId: beta }, connection)).rejects.toMatchObject({ status: 403 });
      await expect(disconnectMcpOAuthGrant(admin, { ...connection, organizationGroupId: organization })).rejects.toMatchObject({ status: 403 });
      await expect(disconnectMcpOAuthGrant(admin, { ...connection, organizationGrantId: bundledGrant.organizationGrantId! })).rejects.toMatchObject({ status: 403 });
      await expect(disconnectMcpOAuthGrant({ ...admin, userId: owner, role: 'owner' }, { ...connection, organizationGrantId: bundledGrant.organizationGrantId! })).rejects.toMatchObject({ status: 403 });
      await expect(disconnectMcpOAuthGrant({ ...admin, userId: owner, role: 'owner' }, { ...connection, organizationGroupId: company })).rejects.toMatchObject({ status: 404 });
      expect(await Promise.all([single, sibling, wide, bundled].map(works))).toEqual([true, true, true, true]);

      await disconnectMcpOAuthGrant(admin, connection);
      expect(await Promise.all([single, sibling, wide, bundled].map(works))).toEqual([false, true, true, true]);
      await expect(exchangeMcpRefreshToken({ clientId: oauthClientId, refreshToken: single.refreshToken, resource: mcpResourceUrl() })).rejects.toThrow('revoked');
      await expect(exchange(pendingCode)).rejects.toThrow('already used');
      await expect(disconnectMcpOAuthGrant(admin, connection)).rejects.toMatchObject({ status: 404 });
      expect(await db()`select 1 from public.audit_events where organization_id = ${alpha} and actor_user_id = ${client}
        and tool = 'assistant_disconnect' and account_id = ${outsider}`).toHaveLength(1);

      await disconnectMcpOAuthGrant({ ...admin, userId: owner, role: 'owner' }, { ...connection, organizationGroupId: organization });
      await disconnectMcpOAuthGrant(viewer, { ...connection, organizationGrantId: bundledGrant.organizationGrantId! });
      expect(await Promise.all([single, sibling, wide, bundled].map(works))).toEqual([false, true, false, false]);
    });
  });
});
