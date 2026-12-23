import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDbForTests, db } from '@/lib/db';
import { mcpResourceUrl, pkceChallenge } from '@/lib/mcp/oauth';
import { stageAccountSelection } from '@/lib/connections/account-selection';
import { authenticateMcpOAuthAccessToken, createMcpAuthorizationCode, exchangeMcpAuthorizationCode, exchangeMcpRefreshToken, listMcpProjects, registerMcpOAuthClient } from '@/lib/mcp/oauth-repository';
import { getOrganizationEntitlement } from '@/lib/billing/plans';
import { transferProject } from '@/lib/organizations/project-transfers';
import { authenticateApiKey, createApiKey, loadEnabledAccountIds, loadGoogleCredential, resolveMembership, upsertGoogleConnection, upsertProviderConnection } from '@/lib/repository';
import { changeDefaultProject, createOrganization, createProject, saveOrganizationMember, updateProject } from '@/lib/organizations/workspaces';

const describeDatabase = process.env.ADPORT_RUN_DATABASE_TESTS === '1' ? describe : describe.skip;

describeDatabase('project transfers between organizations', () => {
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const users: string[] = [];
  const emails: string[] = [];
  const password = 'Local-Project-Transfer-Fixture-123!';
  const verifier = 'v'.repeat(64);
  const redirectUri = 'http://127.0.0.1:45899/callback';
  let owner: string, sourceOwner: string, destinationOwner: string, sourceOnly: string, viewer: string;
  let source: string, destination: string, freeDestination: string, clientId: string;

  async function addEnabledAccounts(projectId: string, count: number) {
    const connectionId = await upsertGoogleConnection({ organizationId: projectId, userId: owner,
      refreshToken: 'synthetic-project-transfer-fixture', accessibleCustomerIds: [] });
    for (let index = 0; index < count; index++) await db()`
      insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, enabled)
      values (${projectId}, ${connectionId}, 'google', ${String(index + 1)}, 'Transfer fixture account', true)`;
    return connectionId;
  }

  async function authorizationCode(projectId: string, organizationGroupId?: string) {
    return createMcpAuthorizationCode({ organizationId: projectId, userId: owner, scopes: ['tools:read'] }, {
      clientId, clientName: 'Transfer fixture', redirectUri, scopes: ['tools:read'], codeChallenge: pkceChallenge(verifier), resource: mcpResourceUrl(),
    }, organizationGroupId);
  }

  function exchange(code: string) {
    return exchangeMcpAuthorizationCode({ clientId, code, codeVerifier: verifier, redirectUri, resource: mcpResourceUrl() });
  }

  const request = (projectId: string) => ({ actorUserId: owner, projectId, sourceOrganizationId: source, destinationOrganizationId: destination });

  async function billingRowsFor(userId: string, organizationId: string) {
    const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email: emails[users.indexOf(userId)]!, password });
    if (signedIn.error) throw signedIn.error;
    const { data, error } = await client.from('organization_subscriptions').select('plan').eq('organization_id', organizationId);
    if (error) throw error;
    return data;
  }

  beforeAll(async () => {
    if (!['localhost', '127.0.0.1'].includes(new URL(process.env.SUPABASE_DB_URL!).hostname)) throw new Error('Project transfer tests require a local database.');
    for (let index = 0; index < 5; index++) {
      const email = `project-transfer-${randomUUID()}@example.test`;
      const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (created.error || !created.data.user) throw created.error ?? new Error('Could not create test user.');
      users.push(created.data.user.id);
      emails.push(email);
    }
    [owner, sourceOwner, destinationOwner, sourceOnly, viewer] = users as [string, string, string, string, string];
    source = await createOrganization(owner, 'Source team');
    destination = await createOrganization(owner, 'Destination team');
    freeDestination = await createOrganization(owner, 'Free team');
    await db()`update public.organization_subscriptions set plan = 'business' where organization_id = ${source}`;
    await db()`update public.organization_subscriptions set plan = 'growth' where organization_id = ${destination}`;
    await saveOrganizationMember({ actorUserId: owner, organizationId: source, userId: sourceOwner, role: 'owner', projectIds: [] });
    await saveOrganizationMember({ actorUserId: owner, organizationId: destination, userId: sourceOwner, role: 'admin', projectIds: [] });
    await saveOrganizationMember({ actorUserId: owner, organizationId: source, userId: destinationOwner, role: 'admin', projectIds: [] });
    await saveOrganizationMember({ actorUserId: owner, organizationId: destination, userId: destinationOwner, role: 'owner', projectIds: [] });
    await saveOrganizationMember({ actorUserId: owner, organizationId: source, userId: sourceOnly, role: 'owner', projectIds: [] });
    clientId = (await registerMcpOAuthClient({ clientName: 'Transfer fixture', redirectUris: [redirectUri],
      grantTypes: ['authorization_code', 'refresh_token'], responseTypes: ['code'], tokenEndpointAuthMethod: 'none' })).clientId;
  });

  afterAll(async () => {
    if (clientId) await db()`delete from private.mcp_oauth_clients where client_id = ${clientId}`;
    if (users.length) {
      await db()`delete from public.organizations project using public.organization_groups company
        where project.organization_group_id = company.id and project.id <> company.default_project_id
          and project.created_by in ${db()(users)}`;
      await db()`delete from public.organizations where created_by in ${db()(users)}`;
      for (const user of users) await admin.auth.admin.deleteUser(user);
    }
    await closeDbForTests();
  });

  it('requires ownership in both organizations and protects the current default', async () => {
    const projectId = await createProject(owner, source, 'Restricted transfer');
    for (const actorUserId of [sourceOwner, destinationOwner, sourceOnly]) {
      await expect(transferProject({ ...request(projectId), actorUserId })).rejects.toMatchObject({ status: 403 });
    }
    await expect(transferProject(request(source))).rejects.toThrow('Choose a different default project');
    await expect(db()`update public.organizations set organization_group_id = ${destination} where id = ${source}`)
      .rejects.toThrow('default project cannot be transferred');
    await expect(transferProject({ ...request(projectId), destinationOrganizationId: source })).rejects.toThrow('different organization');
  });

  it('lets an owner replace and transfer the former default while retaining source billing and assistant access', async () => {
    const original = await createOrganization(owner, 'Separate billing organization');
    const replacement = await createProject(owner, original, 'Replacement');
    const archived = await createProject(owner, original, 'Archived replacement');
    const customerId = `cus_default_${randomUUID()}`;
    const checkoutId = `cs_default_${randomUUID()}`;
    await db()`update public.organization_subscriptions set plan = 'business', billing_provider = 'stripe',
      provider_customer_id = ${customerId} where organization_id = ${original}`;
    await db()`insert into private.billing_checkout_attempts (organization_id, plan, interval, parameters, session_id)
      values (${original}, 'business', 'monthly', '{}', ${checkoutId})`;
    await updateProject(owner, archived, { archived: true });
    await saveOrganizationMember({ actorUserId: owner, organizationId: original, userId: sourceOnly, role: 'owner', projectIds: [] });
    await saveOrganizationMember({ actorUserId: owner, organizationId: original, userId: sourceOwner, role: 'admin', projectIds: [] });
    await updateProject(owner, original, { name: 'Original project' });
    await db()`insert into public.audit_events (organization_id, event, provider, tool, account_id, summary)
      values (${original}, 'subscription_updated', 'cloud', 'stripe_reconcile', '*', 'Previous subscription change')`;

    const organizationGrant = await exchange(await authorizationCode(original, original));
    const pendingCode = await authorizationCode(original, original);
    const projectGrant = await exchange(await authorizationCode(original));
    const change = { actorUserId: owner, organizationId: original, currentDefaultProjectId: original, newDefaultProjectId: replacement };
    await expect(changeDefaultProject({ ...change, actorUserId: sourceOwner })).rejects.toMatchObject({ status: 403 });
    for (const newDefaultProjectId of [archived, destination]) {
      await expect(changeDefaultProject({ ...change, newDefaultProjectId })).rejects.toMatchObject({ status: 400 });
      await expect(db()`update public.organization_groups set default_project_id = ${newDefaultProjectId} where id = ${original}`)
        .rejects.toThrow('The default project must be an active project in this organization');
    }
    await expect(changeDefaultProject(change)).resolves.toBe('Replacement');
    await expect(changeDefaultProject(change)).resolves.toBe('Replacement');
    await expect(changeDefaultProject({ ...change, newDefaultProjectId: original })).rejects.toMatchObject({ status: 409 });
    await expect(updateProject(owner, replacement, { archived: true })).rejects.toThrow('default project cannot be archived');
    expect(await db()`select id from public.audit_events where organization_id = ${replacement} and tool = 'default_project_change'`).toHaveLength(1);
    expect(await authenticateMcpOAuthAccessToken(projectGrant.accessToken)).toMatchObject({ organizationId: original });

    await expect(transferProject({ ...request(original), sourceOrganizationId: original }))
      .resolves.toEqual({ archived: false, destinationProjectId: destination });
    expect(await getOrganizationEntitlement(original)).toMatchObject({ billingOrganizationId: destination, plan: { id: 'growth' } });
    expect(await billingRowsFor(destinationOwner, original)).toEqual([]);
    expect(await billingRowsFor(sourceOnly, original)).toEqual([{ plan: 'business' }]);
    expect(await authenticateMcpOAuthAccessToken(projectGrant.accessToken)).toBeUndefined();
    expect(await db()`select tool from public.audit_events where organization_id = ${original} order by id`)
      .toEqual([{ tool: 'project_update' }, { tool: 'project_transfer' }]);
    expect(await db()`select tool from public.audit_events where organization_id = ${replacement} and tool in ('stripe_reconcile', 'organization_member_save') order by id`)
      .toEqual([{ tool: 'organization_member_save' }, { tool: 'organization_member_save' }, { tool: 'stripe_reconcile' }]);

    await db()`delete from public.organizations where id = ${original}`;
    expect(await getOrganizationEntitlement(replacement)).toMatchObject({ billingOrganizationId: original, plan: { id: 'business' }, providerCustomerId: customerId });
    expect(await db()`select session_id from private.billing_checkout_attempts where organization_id = ${original}`).toEqual([{ sessionId: checkoutId }]);
    const principal = await authenticateMcpOAuthAccessToken(organizationGrant.accessToken);
    expect(principal).toMatchObject({ organizationId: replacement, oauthOrganizationGroupId: original });
    expect((await listMcpProjects(principal!)).map(project => project.id)).toEqual([replacement]);
    const refreshed = await exchangeMcpRefreshToken({ clientId, refreshToken: organizationGrant.refreshToken, resource: mcpResourceUrl() });
    expect(await authenticateMcpOAuthAccessToken(refreshed.accessToken)).toMatchObject({ organizationId: replacement, oauthOrganizationGroupId: original });
    const exchanged = await exchange(pendingCode);
    expect(await authenticateMcpOAuthAccessToken(exchanged.accessToken)).toMatchObject({ organizationId: replacement, oauthOrganizationGroupId: original });
  });

  it('moves the project in place and replaces source access with destination access', async () => {
    const projectId = await createProject(owner, source, 'Client launch');
    const connectionId = await addEnabledAccounts(projectId, 1);
    const selectionId = randomUUID();
    const pendingConnectionId = await upsertProviderConnection({ organizationId: projectId, userId: owner, provider: 'meta',
      credential: { accessToken: 'synthetic-pending-grant' }, selectionId });
    await db()`insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, enabled)
      values (${projectId}, ${pendingConnectionId}, 'meta', 'act_1', 'Previous enabled account', true)`;
    await stageAccountSelection({ principal: { userId: owner, organizationId: projectId, role: 'owner', scopes: [] },
      id: selectionId, connectionId: pendingConnectionId, provider: 'meta', accounts: [], returnPath: '/dashboard/accounts' });
    await db()`update public.organization_settings set data_retention_days = 400 where organization_id = ${projectId}`;
    await db()`insert into public.organization_memberships (organization_id, user_id, role) values (${projectId}, ${viewer}, 'viewer')`;
    const key = await createApiKey({ organizationId: projectId, userId: sourceOnly, name: 'Source key', scopes: ['tools:read'] });
    const legacy = await exchange(await authorizationCode(projectId));
    const unusedCode = await authorizationCode(projectId);
    const sourceGrant = await exchange(await authorizationCode(projectId, source));
    const destinationGrant = await exchange(await authorizationCode(destination, destination));
    const pendingId = randomUUID();
    await db()`insert into public.pending_operations (id, organization_id, provider, operation_hash, operation, preview, created_at, expires_at)
      values (${pendingId}, ${projectId}, 'google', 'local-fixture', '{}', '{}', now(), now() + interval '15 minutes')`;
    await db()`insert into private.member_invitations
      (token_hash, organization_group_id, project_id, project_ids, email, role, invited_by) values
      (${randomUUID()}, ${source}, ${projectId}, '{}', 'project@example.test', 'viewer', ${owner}),
      (${randomUUID()}, ${source}, null, ${[projectId, source]}, 'scoped@example.test', 'viewer', ${owner}),
      (${randomUUID()}, ${source}, null, '{}', 'unrelated@example.test', 'admin', ${owner})`;

    const outcomes = await Promise.allSettled([transferProject(request(projectId)), transferProject(request(projectId))]);
    expect(outcomes.filter(result => result.status === 'fulfilled')).toEqual([
      { status: 'fulfilled', value: { archived: false, destinationProjectId: destination } },
    ]);
    expect(outcomes.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect((await getOrganizationEntitlement(projectId)).billingOrganizationId).toBe(destination);
    expect((await resolveMembership(destinationOwner, projectId)).role).toBe('owner');
    await expect(resolveMembership(sourceOnly, projectId)).rejects.toThrow('access');
    await expect(resolveMembership(viewer, projectId)).rejects.toThrow('access');
    expect((await loadGoogleCredential(projectId))?.connectionId).toBe(connectionId);
    expect(await loadEnabledAccountIds(projectId)).toEqual({ google: new Set(['1']) });
    expect(await db()`select id from private.provider_account_selections where id = ${selectionId}`).toHaveLength(0);
    expect(await db()`select data_retention_days from public.organization_settings where organization_id = ${projectId}`)
      .toMatchObject([{ dataRetentionDays: 365 }]);
    expect(await authenticateApiKey(key.key)).toBeUndefined();
    await expect(createApiKey({ organizationId: projectId, userId: sourceOnly, name: 'Old access', scopes: ['tools:read'] })).rejects.toThrow('access');
    await expect(upsertGoogleConnection({ organizationId: projectId, userId: sourceOnly,
      refreshToken: 'synthetic-invalid-after-transfer', accessibleCustomerIds: [] })).rejects.toThrow('access');
    expect(await authenticateMcpOAuthAccessToken(legacy.accessToken)).toBeUndefined();
    await expect(exchangeMcpRefreshToken({ clientId, refreshToken: legacy.refreshToken, resource: mcpResourceUrl() })).rejects.toThrow('revoked');
    await expect(exchange(unusedCode)).rejects.toThrow('already used');
    const sourcePrincipal = (await authenticateMcpOAuthAccessToken(sourceGrant.accessToken))!;
    const destinationPrincipal = (await authenticateMcpOAuthAccessToken(destinationGrant.accessToken))!;
    expect((await listMcpProjects(sourcePrincipal)).map(project => project.id)).not.toContain(projectId);
    expect((await listMcpProjects(destinationPrincipal)).map(project => project.id)).toContain(projectId);
    expect(await db()`select id from public.pending_operations where id = ${pendingId} and consumed_at is not null`).toHaveLength(1);
    const canceled = await db()<Array<{ email: string }>>`select email from private.member_invitations
      where organization_group_id = ${source} and canceled_at is not null order by email`;
    expect(canceled.map(invitation => invitation.email)).toEqual(['project@example.test', 'scoped@example.test']);
    const audit = await db()<Array<{ organizationId: string }>>`select organization_id from public.audit_events
      where tool = 'project_transfer' and account_id = ${projectId}`;
    expect(audit.map(event => event.organizationId).sort()).toEqual([source, projectId].sort());
  });

  it('leaves access and connections intact when the destination lacks account capacity', async () => {
    const projectId = await createProject(owner, source, 'Capacity check');
    await addEnabledAccounts(projectId, 1);
    await addEnabledAccounts(freeDestination, 2);
    const key = await createApiKey({ organizationId: projectId, userId: sourceOnly, name: 'Capacity test key', scopes: ['tools:read'] });
    await expect(transferProject({ ...request(projectId), destinationOrganizationId: freeDestination })).rejects.toThrow('Free team would have 3 enabled ad accounts');
    expect((await resolveMembership(sourceOnly, projectId)).role).toBe('owner');
    expect(await authenticateApiKey(key.key)).toMatchObject({ organizationId: projectId });
    expect((await getOrganizationEntitlement(projectId)).billingOrganizationId).toBe(source);
  });

  it('keeps an archived project archived when transferring it', async () => {
    const projectId = await createProject(owner, source, 'Archived project');
    await updateProject(owner, projectId, { archived: true });
    await expect(transferProject({ ...request(projectId), destinationOrganizationId: freeDestination })).resolves.toEqual({ archived: true, destinationProjectId: freeDestination });
    await expect(resolveMembership(owner, projectId)).rejects.toThrow('access');
    await updateProject(owner, projectId, { archived: false });
    expect((await getOrganizationEntitlement(projectId)).billingOrganizationId).toBe(freeDestination);
  });
});
