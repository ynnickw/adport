import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, closeDbForTests } from '@/lib/db';
import { resetEnvForTests } from '@/lib/env';
import { rememberSelection, getAccountSelection, getConnectionRevision, saveAccountSelection, stageAccountSelection } from '@/lib/connections/account-selection';
import { listConnections, listOrganizationAdAccounts, loadEnabledAccountIds, loadProviderCredentials, removeProviderConnection, removeUnactivatedProviderConnection, setOrganizationAdAccountEnabled, upsertProviderConnection } from '@/lib/repository';
import { appleUserDigest, shareAppleGrant } from '@/lib/connections/platforms/apple-shared-login';
import type { TenantPrincipal } from '@/lib/types';
import { createProject } from '@/lib/organizations/workspaces';
import { isLocalAdportTestDatabase } from './local-adport-database';

const databaseUrl = process.env.ADPORT_SELECTION_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;
suite('one-time provider account selection (local database)', () => {
  let admin: ReturnType<typeof postgres>;
  let principal: TenantPrincipal;
  let other: TenantPrincipal;
  const users: string[] = [];
  let id: string;
  let connectionId: string;
  const accounts = [{ provider: 'google', id: 'chosen', name: 'Chosen account', currency: 'EUR' }, { provider: 'google', id: 'excluded', name: 'Do not import' }];

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!isLocalAdportTestDatabase(url)) throw new Error('Selection tests require an explicit local Adport database.');
    process.env.SUPABASE_DB_URL = databaseUrl;
    resetEnvForTests();
    admin = postgres(databaseUrl!, { max: 1 });
    for (let i = 0; i < 2; i++) {
      const userId = randomUUID(); users.push(userId);
      await admin`insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
        values (${userId}, ${`selection-${userId}@example.test`}, now(), '{}'::jsonb)`;
      const [membership] = await admin`select organization_id from public.organization_memberships where user_id = ${userId}`;
      const value: TenantPrincipal = { organizationId: membership!.organization_id, userId, role: 'owner', scopes: [] };
      if (i === 0) principal = value; else other = value;
    }
  });
  afterAll(async () => {
    if (!admin) return;
    for (const userId of users) {
      await admin`delete from public.organizations where id in (select organization_id from public.organization_memberships where user_id = ${userId})`;
      await admin`delete from auth.users where id = ${userId}`;
    }
    await closeDbForTests(); await admin.end();
  });
  beforeEach(async () => {
    await db()`delete from public.connections where organization_id = ${principal.organizationId} and provider in ('google', 'gtm', 'openai')`;
    id = randomUUID();
    connectionId = await upsertProviderConnection({ organizationId: principal.organizationId, userId: principal.userId!, provider: 'google', credential: { refreshToken: 'fixture-only' }, selectionId: id });
    await stageAccountSelection({ principal, id, connectionId, provider: 'google', accounts, returnPath: '/dashboard/accounts?select_provider=google' });
  });

  it('keeps discovered accounts private and disables runtime access until saved', async () => {
    expect(await listOrganizationAdAccounts(principal.organizationId)).toEqual([]);
    expect(await loadEnabledAccountIds(principal.organizationId)).toEqual({});
    expect(await loadProviderCredentials(principal.organizationId)).toEqual({});
    expect(await loadProviderCredentials(principal.organizationId, true)).toHaveProperty('google');
    expect((await getAccountSelection(principal, id))?.accounts).toEqual(accounts);
    const [row] = await admin`select ciphertext from private.provider_account_selections where id = ${id}`;
    expect(row!.ciphertext).not.toContain('Do not import');
  });

  it('restores a private draft and only enables newly added accounts on reconnect', async () => {
    await saveAccountSelection(principal, id, ['chosen']);
    const next = randomUUID();
    await stageAccountSelection({ principal, id: next, provider: 'google', accounts,
      previous: await getConnectionRevision(principal.organizationId, 'google'),
      grant: { credential: { refreshToken: 'new-fixture' }, scopes: [] }, returnPath: '/dashboard/accounts' });
    const draft = { accountIds: ['chosen', 'excluded'], pageIds: [] };
    await expect(rememberSelection(other, next, draft)).rejects.toThrow();
    await expect(rememberSelection(principal, next, { ...draft, accountIds: ['missing'] })).rejects.toThrow();
    await rememberSelection(principal, next, draft);
    expect((await getAccountSelection(principal, next))?.draft).toEqual(draft);
    expect(await loadEnabledAccountIds(principal.organizationId)).toEqual({});
    const saved = await saveAccountSelection(principal, next, draft.accountIds, undefined,
      { maxActiveAccounts: 1, currentPlan: 'Free', currentPlanId: 'free' });
    expect(saved.enabledCount).toBe(1);
    expect((await loadEnabledAccountIds(principal.organizationId)).google).toEqual(new Set(['excluded']));
    await expect(rememberSelection(principal, next, draft)).rejects.toThrow();
  });

  it('keeps a working grant and enabled accounts until a verified replacement is saved', async () => {
    await saveAccountSelection(principal, id, ['chosen'], undefined,
      { maxActiveAccounts: 3, currentPlan: 'Free', currentPlanId: 'free' });
    const previous = await getConnectionRevision(principal.organizationId, 'google');
    const replacementId = randomUUID();
    const replacement = { principal, id: replacementId, provider: 'google' as const, accounts, previous,
      grant: { credential: { refreshToken: 'replacement-only' }, scopes: ['replacement-scope'] }, returnPath: '/dashboard/connections' };
    await stageAccountSelection(replacement);
    await expect(stageAccountSelection({ ...replacement, id: randomUUID() })).rejects.toThrow(/changed during authorization/);
    expect((await loadProviderCredentials(principal.organizationId)).google?.refreshToken).toBe('fixture-only');
    expect((await loadEnabledAccountIds(principal.organizationId)).google).toEqual(new Set(['chosen']));
    expect((await listConnections(principal.organizationId, principal.userId)).find(item => item.provider === 'google'))
      .toMatchObject({ accountSelectionId: null, pendingReconnectId: replacementId });
    expect((await listConnections(principal.organizationId, other.userId)).find(item => item.provider === 'google')?.pendingReconnectId).toBeNull();
    expect(await getAccountSelection(principal, replacementId)).not.toHaveProperty('grant');
    const [staged] = await admin`select ciphertext from private.provider_account_selections where id = ${replacementId}`;
    expect(staged!.ciphertext).not.toContain('replacement-only');
    await expect(saveAccountSelection(principal, replacementId, ['excluded'], undefined,
      { maxActiveAccounts: 0, currentPlan: 'Free', currentPlanId: 'free' })).rejects.toThrow(/plan allows/);
    expect((await loadProviderCredentials(principal.organizationId)).google?.refreshToken).toBe('fixture-only');
    expect((await loadEnabledAccountIds(principal.organizationId)).google).toEqual(new Set(['chosen']));

    const results = await Promise.allSettled([saveAccountSelection(principal, replacementId, ['chosen']), saveAccountSelection(principal, replacementId, ['chosen'])]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect((await loadProviderCredentials(principal.organizationId)).google?.refreshToken).toBe('replacement-only');
    expect((await loadEnabledAccountIds(principal.organizationId)).google).toEqual(new Set(['chosen']));
    expect((await listConnections(principal.organizationId, principal.userId)).find(item => item.provider === 'google'))
      .toMatchObject({ accountSelectionId: null, pendingReconnectId: null, scopes: ['replacement-scope'] });
  });

  it('keeps an active connection after candidate expiry and rejects a late discovery after disconnect', async () => {
    await saveAccountSelection(principal, id, ['chosen']);
    const previous = await getConnectionRevision(principal.organizationId, 'google');
    const replacementId = randomUUID();
    const replacement = { principal, id: replacementId, provider: 'google' as const, accounts, previous,
      grant: { credential: { refreshToken: 'replacement-only' }, scopes: [] }, returnPath: '/dashboard/connections' };
    await stageAccountSelection(replacement);
    await admin`update private.provider_account_selections set expires_at = now() - interval '1 minute' where id = ${replacementId}`;
    expect(await getAccountSelection(principal, replacementId)).toBeUndefined();
    expect((await loadProviderCredentials(principal.organizationId)).google?.refreshToken).toBe('fixture-only');
    const disconnected = await getConnectionRevision(principal.organizationId, 'google');
    await removeProviderConnection(principal.organizationId, 'google', connectionId);
    await expect(stageAccountSelection({ ...replacement, previous: disconnected })).rejects.toThrow(/changed during authorization/);
    expect(await getConnectionRevision(principal.organizationId, 'google')).toBeUndefined();
  });

  it('hands a new Apple sign-in to the other projects of the same Apple user and manager', async () => {
    const [company] = await admin`select organization_group_id from public.organizations where id = ${principal.organizationId}`;
    const projects: string[] = [];
    for (const name of ['Same login', 'Another login', 'Old connection']) {
      const [project] = await admin`insert into public.organizations (name, slug, created_by, organization_group_id)
        values (${name}, ${`apple-${randomUUID()}`}, ${principal.userId!}, ${company!.organization_group_id}) returning id`;
      projects.push(project!.id);
    }
    const [same, another, old] = projects as [string, string, string];
    const connect = (organizationId: string, userId: string, credential: { refreshToken: string; userDigest?: string }) =>
      upsertProviderConnection({ organizationId, userId, provider: 'apple', credential });
    const refreshToken = async (organizationId: string) => (await loadProviderCredentials(organizationId)).apple?.refreshToken;
    try {
      await connect(same, principal.userId!, { refreshToken: 'ended', userDigest: appleUserDigest(1) });
      await connect(another, principal.userId!, { refreshToken: 'another', userDigest: appleUserDigest(2) });
      await connect(old, principal.userId!, { refreshToken: 'unknown' });
      await connect(other.organizationId, other.userId!, { refreshToken: 'foreign', userDigest: appleUserDigest(1) });
      const appleId = randomUUID();
      await stageAccountSelection({ principal, id: appleId, provider: 'apple', accounts: [{ provider: 'apple', id: '1', name: 'Apple' }], previous: undefined,
        grant: { credential: { refreshToken: 'ended', userDigest: appleUserDigest(1) }, scopes: ['searchads'] }, returnPath: '/dashboard/connections' });
      await rememberSelection(principal, appleId, { accountIds: ['1'], pageIds: [] });
      await shareAppleGrant(principal.userId!, { refreshToken: 'newest', userDigest: appleUserDigest(1) });
      expect(await refreshToken(same)).toBe('newest');
      expect((await loadProviderCredentials(same)).apple?.userDigest).toBe(appleUserDigest(1));
      expect(await refreshToken(another)).toBe('another');
      expect(await refreshToken(old)).toBe('unknown');
      expect(await refreshToken(other.organizationId)).toBe('foreign');
      expect(await admin`select event, tool, actor_user_id from public.audit_events where organization_id = ${same} and provider = 'apple'`)
        .toMatchObject([{ event: 'note', tool: 'oauth_connect', actor_user_id: principal.userId }]);
      // The account picker was open during the new sign-in. It keeps its choice and saves the new grant.
      expect((await getAccountSelection(principal, appleId))?.draft).toEqual({ accountIds: ['1'], pageIds: [] });
      await saveAccountSelection(principal, appleId, ['1']);
      expect(await refreshToken(principal.organizationId)).toBe('newest');
    } finally {
      await admin`delete from public.connections where provider = 'apple' and organization_id = any(${[principal.organizationId, other.organizationId]}::uuid[])`;
      await admin`delete from public.organizations where id = any(${projects}::uuid[])`;
    }
  });

  it('can remove a first pending connection with no active grant', async () => {
    const pendingId = randomUUID();
    await stageAccountSelection({ principal, id: pendingId, provider: 'openai', accounts: [], previous: undefined,
      grant: { credential: { apiKey: 'unactivated-only' }, scopes: [] }, returnPath: '/dashboard/connections' });
    expect((await loadProviderCredentials(principal.organizationId, true)).openai).toBeUndefined();
    expect(await getAccountSelection(principal, pendingId)).toBeDefined();
    await expect(removeUnactivatedProviderConnection(principal, 'openai')).resolves.toBe(true);
    expect(await getAccountSelection(principal, pendingId)).toBeUndefined();
  });

  it('keeps Matomo sites during reconnect and clears prior access for a different instance using the same site ID', async () => {
    const sites = [{ provider: 'matomo', id: '1', name: 'First site' }];
    const first = randomUUID();
    const second = randomUUID();
    await stageAccountSelection({ principal, id: first, provider: 'matomo', accounts: sites, previous: undefined,
      grant: { credential: { url: 'https://analytics.example.test', tokenAuth: 'old' }, scopes: [] }, returnPath: '/dashboard/analytics' });
    await saveAccountSelection(principal, first, ['1'], undefined, { maxActiveAccounts: 0, currentPlan: 'Free', currentPlanId: 'free' });
    try {
      const previous = await getConnectionRevision(principal.organizationId, 'matomo');
      await stageAccountSelection({ principal, id: second, provider: 'matomo', accounts: sites, previous,
        grant: { credential: { url: 'https://other.example.test', tokenAuth: 'new' }, scopes: [] }, returnPath: '/dashboard/analytics' });
      expect((await getAccountSelection(principal, second))?.replacesInventory).toBe(true);
      expect((await loadEnabledAccountIds(principal.organizationId)).matomo).toEqual(new Set(['1']));
      expect((await loadProviderCredentials(principal.organizationId)).matomo?.url).toBe('https://analytics.example.test');
      await saveAccountSelection(principal, second, ['1']);
      expect((await loadEnabledAccountIds(principal.organizationId)).matomo).toBeUndefined();
      expect((await loadProviderCredentials(principal.organizationId)).matomo?.url).toBe('https://other.example.test');
    } finally {
      await admin`delete from public.connections where organization_id = ${principal.organizationId} and provider = 'matomo'`;
    }
  });

  it('clears PostHog project access when a reconnect switches Cloud region, since project IDs are regional', async () => {
    const projects = [{ provider: 'posthog', id: '2', name: 'Project' }];
    const grant = (region: 'us' | 'eu') => ({ credential: { region, projectIds: ['2'], scopes: ['project:read'], grantId: randomUUID(),
      accessToken: 'local-posthog-access', refreshToken: 'local-posthog-refresh', expiresAt: 4102444800 }, scopes: [] });
    const first = randomUUID(), same = randomUUID(), other = randomUUID();
    await stageAccountSelection({ principal, id: first, provider: 'posthog', accounts: projects, previous: undefined, grant: grant('us'), returnPath: '/dashboard/analytics' });
    await saveAccountSelection(principal, first, ['2'], undefined, { maxActiveAccounts: 0, currentPlan: 'Free', currentPlanId: 'free' });
    try {
      await stageAccountSelection({ principal, id: same, provider: 'posthog', accounts: projects, previous: await getConnectionRevision(principal.organizationId, 'posthog'),
        grant: grant('us'), returnPath: '/dashboard/analytics' });
      expect((await getAccountSelection(principal, same))?.replacesInventory).toBeFalsy();
      await stageAccountSelection({ principal, id: other, provider: 'posthog', accounts: projects, previous: await getConnectionRevision(principal.organizationId, 'posthog'),
        grant: grant('eu'), returnPath: '/dashboard/analytics' });
      expect((await getAccountSelection(principal, other))?.replacesInventory).toBe(true);
      await saveAccountSelection(principal, other, ['2']);
      expect((await loadEnabledAccountIds(principal.organizationId)).posthog).toBeUndefined();
      expect((await loadProviderCredentials(principal.organizationId)).posthog?.region).toBe('eu');
    } finally {
      await admin`delete from public.connections where organization_id = ${principal.organizationId} and provider = 'posthog'`;
    }
  });

  it('stores a GTM grant with tenant-bound encryption and enables only the chosen GTM account', async () => {
    const selectionId = randomUUID();
    const connectionId = await upsertProviderConnection({ organizationId: principal.organizationId, userId: principal.userId!,
      provider: 'gtm', credential: { refreshToken: 'gtm-fixture-only' }, selectionId });
    await stageAccountSelection({ principal, id: selectionId, connectionId, provider: 'gtm',
      accounts: [{ provider: 'gtm', id: '101', name: 'Tracking account' }], returnPath: '/dashboard/accounts' });
    await expect(getAccountSelection(other, selectionId)).resolves.toBeUndefined();
    await saveAccountSelection(principal, selectionId, ['101'], undefined,
      { maxActiveAccounts: 3, currentPlan: 'Free', currentPlanId: 'free' });
    expect((await loadEnabledAccountIds(principal.organizationId)).gtm).toEqual(new Set(['101']));
    expect((await loadProviderCredentials(principal.organizationId)).gtm).toMatchObject({ refreshToken: 'gtm-fixture-only' });
    expect((await loadProviderCredentials(other.organizationId)).gtm).toBeUndefined();
    const [credential] = await admin`select ciphertext from private.provider_credentials where connection_id = ${connectionId}`;
    expect(credential!.ciphertext).not.toContain('gtm-fixture-only');
  });

  it('encrypts OpenAI keys, isolates tenants, and requires selection before runtime access', async () => {
    const selectionId = randomUUID();
    const connectionId = await upsertProviderConnection({ organizationId: principal.organizationId, userId: principal.userId!,
      provider: 'openai', credential: { apiKey: 'openai-fixture-only' }, selectionId });
    await stageAccountSelection({ principal, id: selectionId, connectionId, provider: 'openai',
      accounts: [{ provider: 'openai', id: 'adacct_selected', name: 'Advertiser account' }], returnPath: '/dashboard/connections' });
    expect((await loadProviderCredentials(principal.organizationId)).openai).toBeUndefined();
    await expect(getAccountSelection(other, selectionId)).resolves.toBeUndefined();
    await saveAccountSelection(principal, selectionId, ['adacct_selected'], undefined,
      { maxActiveAccounts: 3, currentPlan: 'Reader', currentPlanId: 'free' });
    expect((await loadEnabledAccountIds(principal.organizationId)).openai).toEqual(new Set(['adacct_selected']));
    expect((await loadProviderCredentials(principal.organizationId)).openai).toMatchObject({ apiKey: 'openai-fixture-only' });
    expect((await loadProviderCredentials(other.organizationId)).openai).toBeUndefined();
    const [credential] = await admin`select ciphertext from private.provider_credentials where connection_id = ${connectionId}`;
    expect(credential!.ciphertext).not.toContain('openai-fixture-only');
  });

  it('saves only the selected subset, removes the snapshot and rejects replay', async () => {
    expect(await saveAccountSelection(principal, id, ['chosen'])).toMatchObject({ count: 1, returnPath: '/dashboard/accounts?select_provider=google&accounts_saved=google' });
    expect(await listOrganizationAdAccounts(principal.organizationId)).toMatchObject([{ accountId: 'chosen', enabled: false }]);
    expect(await getAccountSelection(principal, id)).toBeUndefined();
    expect(await admin`select id from private.provider_account_selections where id = ${id}`).toHaveLength(0);
    await expect(saveAccountSelection(principal, id, ['excluded'])).rejects.toThrow(/expired or was already saved/);
    await expect(setOrganizationAdAccountEnabled({ principal, provider: 'google', accountId: 'excluded', enabled: true, maxActiveAccounts: 3, currentPlan: 'Reader', recommendedPlan: 'pro' })).rejects.toThrow(/not found/);
  });

  const activation = { maxActiveAccounts: 3, currentPlan: 'Free', currentPlanId: 'free' as const };
  it('explicitly adds and enables the chosen accounts in one transaction', async () => {
    await saveAccountSelection(principal, id, ['chosen'], undefined, activation);
    expect(await listOrganizationAdAccounts(principal.organizationId)).toMatchObject([{ accountId: 'chosen', enabled: true }]);
    expect((await loadEnabledAccountIds(principal.organizationId)).google).toEqual(new Set(['chosen']));
  });

  it('rolls back the entire selection on capacity failure and still allows import only', async () => {
    await expect(saveAccountSelection(principal, id, ['chosen', 'excluded'], undefined, { ...activation, maxActiveAccounts: 1 })).rejects.toThrow(/Choose fewer accounts/);
    expect(await listOrganizationAdAccounts(principal.organizationId)).toEqual([]);
    expect(await getAccountSelection(principal, id)).toBeDefined();
    await saveAccountSelection(principal, id, ['chosen', 'excluded']);
    expect((await listOrganizationAdAccounts(principal.organizationId)).every(account => !account.enabled)).toBe(true);
  });

  it('serializes batch enables across projects sharing one allowance', async () => {
    const [project] = await admin`select organization_group_id from public.organizations where id = ${principal.organizationId}`;
    const nextProject = await createProject(principal.userId!, project!.organization_group_id, 'Concurrent account selection');
    try {
      const second = { ...principal, organizationId: nextProject };
      const secondId = randomUUID();
      const connection = await upsertProviderConnection({ organizationId: nextProject, userId: principal.userId!, provider: 'google', credential: { refreshToken: 'fixture-only' }, selectionId: secondId });
      await stageAccountSelection({ principal: second, id: secondId, connectionId: connection, provider: 'google', accounts, returnPath: '/onboarding' });
      const results = await Promise.allSettled([
        saveAccountSelection(principal, id, ['chosen', 'excluded'], undefined, activation),
        saveAccountSelection(second, secondId, ['chosen', 'excluded'], undefined, activation),
      ]);
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      const enabled = [...await listOrganizationAdAccounts(principal.organizationId), ...await listOrganizationAdAccounts(nextProject)].filter(account => account.enabled);
      expect(enabled).toHaveLength(2);
    } finally { await admin`delete from public.organizations where id = ${nextProject}`; }
  });

  it('rejects foreign organizations, other users and non-admins', async () => {
    expect(await getAccountSelection(other, id)).toBeUndefined();
    expect(await getAccountSelection({ ...principal, userId: other.userId }, id)).toBeUndefined();
    await expect(saveAccountSelection(other, id, ['chosen'])).rejects.toThrow(/expired/);
    await expect(saveAccountSelection({ ...principal, userId: other.userId }, id, ['chosen'])).rejects.toThrow(/access to this organization/);
    await expect(saveAccountSelection({ ...principal, role: 'member' }, id, ['chosen'])).rejects.toThrow(/Owner or admin/);
    await expect(getAccountSelection({ ...principal, role: 'viewer' }, id)).rejects.toThrow(/Owner or admin/);
    expect(await getAccountSelection(principal, id)).toBeDefined();
  });

  it('rejects fabricated IDs and duplicates without partially saving', async () => {
    for (const values of [['chosen', 'fabricated'], ['chosen', 'chosen']]) {
      await expect(saveAccountSelection(principal, id, values)).rejects.toThrow(/Only accounts returned/);
      expect(await listOrganizationAdAccounts(principal.organizationId)).toEqual([]);
      expect(await getAccountSelection(principal, id)).toBeDefined();
    }
  });

  it('expires the picker and requires reauthorization', async () => {
    await admin`update private.provider_account_selections set expires_at = now() - interval '1 second' where id = ${id}`;
    expect(await getAccountSelection(principal, id)).toBeUndefined();
    await expect(saveAccountSelection(principal, id, ['chosen'])).rejects.toThrow(/expired/);
  });

  it('invalidates old selections on reauthorization and preserves selected active access', async () => {
    await saveAccountSelection(principal, id, ['chosen']);
    await setOrganizationAdAccountEnabled({ principal, provider: 'google', accountId: 'chosen', enabled: true, maxActiveAccounts: 3, currentPlan: 'Reader', recommendedPlan: 'pro' });
    const nextId = randomUUID();
    await upsertProviderConnection({ organizationId: principal.organizationId, userId: principal.userId!, provider: 'google', credential: { refreshToken: 'next-fixture' }, selectionId: nextId });
    expect(await loadEnabledAccountIds(principal.organizationId)).toEqual({});
    await expect(stageAccountSelection({ principal, id, connectionId, provider: 'google', accounts, returnPath: '/dashboard/accounts' })).rejects.toThrow(/replaced/);
    await stageAccountSelection({ principal, id: nextId, connectionId, provider: 'google', accounts, returnPath: '/onboarding' });
    await saveAccountSelection(principal, nextId, ['chosen']);
    expect((await loadEnabledAccountIds(principal.organizationId)).google).toEqual(new Set(['chosen']));
  });

  it('supports selecting none and removes previously added accounts', async () => {
    await saveAccountSelection(principal, id, ['chosen']);
    const nextId = randomUUID();
    await upsertProviderConnection({ organizationId: principal.organizationId, userId: principal.userId!, provider: 'google', credential: { refreshToken: 'next-fixture' }, selectionId: nextId });
    await stageAccountSelection({ principal, id: nextId, connectionId, provider: 'google', accounts, returnPath: '/dashboard/accounts' });
    await saveAccountSelection(principal, nextId, []);
    expect(await listOrganizationAdAccounts(principal.organizationId)).toEqual([]);
    const [connection] = await admin`select external_label, external_subject, account_selection_id from public.connections where id = ${connectionId}`;
    expect(connection).toMatchObject({ external_label: '0 added Google Ads account(s)', external_subject: null, account_selection_id: null });
  });

  it('serializes concurrent saves so a snapshot can be consumed only once', async () => {
    const results = await Promise.allSettled([saveAccountSelection(principal, id, ['chosen']), saveAccountSelection(principal, id, ['excluded'])]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(await listOrganizationAdAccounts(principal.organizationId)).toHaveLength(1);
  });

  it('denies direct snapshot reads to browser database roles', async () => {
    for (const role of ['anon', 'authenticated']) {
      await expect(admin.begin(async sql => {
        await sql.unsafe(`set local role ${role}`);
        await sql`select * from private.provider_account_selections`;
      })).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('atomically saves Meta Page scope and rejects omitted, duplicate or invented Pages', async () => {
    const metaId = randomUUID();
    const metaConnection = await upsertProviderConnection({ organizationId: principal.organizationId, userId: principal.userId!,
      provider: 'meta', credential: { accessToken: 'fixture-meta' }, selectionId: metaId });
    await stageAccountSelection({ principal, id: metaId, connectionId: metaConnection, provider: 'meta',
      accounts: [{ provider: 'meta', id: 'ad', name: 'Meta account' }],
      pages: [{ id: '123', name: 'Chosen Page' }, { id: '456', name: 'Excluded Page' }], returnPath: '/dashboard/accounts' });
    expect((await getAccountSelection(principal, metaId))?.pages).toHaveLength(2);
    await expect(saveAccountSelection(principal, metaId, ['ad'])).rejects.toThrow(/Choose Facebook Pages/);
    for (const ids of [['999'], ['123', '123']]) {
      await expect(saveAccountSelection(principal, metaId, ['ad'], ids)).rejects.toThrow(/Only Pages returned/);
    }
    await expect(saveAccountSelection(other, metaId, ['ad'], ['123'])).rejects.toThrow(/expired/);
    await saveAccountSelection(principal, metaId, ['ad'], ['123']);
    expect((await loadProviderCredentials(principal.organizationId)).meta).toMatchObject({ selectedPageIds: ['123'], accessToken: 'fixture-meta' });
    await expect(saveAccountSelection(principal, metaId, ['ad'], ['456'])).rejects.toThrow(/expired/);
    const renewal = randomUUID();
    await stageAccountSelection({ principal, id: renewal, provider: 'meta', accounts: [],
      previous: await getConnectionRevision(principal.organizationId, 'meta'),
      grant: { credential: { accessToken: 'staged-meta' }, scopes: [] },
      pages: [{ id: '123', name: 'Page' }], returnPath: '/dashboard/accounts' });
    expect((await getAccountSelection(principal, renewal))?.initialPageIds).toEqual(['123']);
    await saveAccountSelection(principal, renewal, [], ['123']);
    const nextId = randomUUID();
    await upsertProviderConnection({ organizationId: principal.organizationId, userId: principal.userId!, provider: 'meta', credential: { accessToken: 'next-meta' }, selectionId: nextId });
    await stageAccountSelection({ principal, id: nextId, connectionId: metaConnection, provider: 'meta', accounts: [], pages: [{ id: '123', name: 'Page' }], returnPath: '/dashboard/accounts' });
    await saveAccountSelection(principal, nextId, [], []);
    expect((await loadProviderCredentials(principal.organizationId)).meta).toMatchObject({ selectedPageIds: [] });
  });
});
