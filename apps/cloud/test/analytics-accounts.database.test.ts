import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDbForTests, db } from '@/lib/db';
import { resetEnvForTests } from '@/lib/env';
import { saveAccountSelection, stageAccountSelection } from '@/lib/connections/account-selection';
import { applyOrganizationPlanLimits } from '@/lib/billing/billing';
import { getOrganizationUsage } from '@/lib/billing/usage';
import { createProject, listOrganizationProjects, organizationActiveAccounts } from '@/lib/organizations/workspaces';
import { disconnectHostedConnection, hostedAccessToken, microsoftGrant } from '@/lib/connections/hosted-grant';
import { getOrganizationEntitlement } from '@/lib/billing/plans';
import { listOrganizationAdAccounts, loadProviderCredential, setOrganizationAdAccountEnabled, syncDiscoveredAccounts, upsertProviderConnection } from '@/lib/repository';
import type { TenantPrincipal } from '@/lib/types';
import { isLocalAdportTestDatabase } from './local-adport-database';

const databaseUrl = process.env.ADPORT_SELECTION_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;
suite('analytics accounts do not consume advertising capacity', () => {
  let admin: ReturnType<typeof postgres>;
  const userId = randomUUID();
  let principal: TenantPrincipal;
  let sibling: string;
  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!isLocalAdportTestDatabase(url)) throw new Error('Analytics capacity tests require a local Adport database.');
    process.env.SUPABASE_DB_URL = databaseUrl; resetEnvForTests();
    admin = postgres(databaseUrl!, { max: 1 });
    await admin`insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
      values (${userId}, ${`analytics-${userId}@example.test`}, now(), '{}'::jsonb)`;
    const [membership] = await admin`select organization_id from public.organization_memberships where user_id = ${userId}`;
    principal = { organizationId: membership!.organization_id, userId, role: 'owner', scopes: [] };
    sibling = await createProject(userId, principal.organizationId, 'Analytics sibling');
    const connectionId = await upsertProviderConnection({ organizationId: principal.organizationId, userId, provider: 'google', credential: { refreshToken: 'local-fixture' } });
    for (let i = 0; i < 5; i++) await db()`insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, enabled)
      values (${principal.organizationId}, ${connectionId}, 'google', ${String(i)}, 'Local advertising fixture', ${i < 2})`;
  });
  afterAll(async () => {
    if (principal) {
      await admin`delete from public.organizations where id = ${sibling}`;
      await admin`delete from public.organizations where id = ${principal.organizationId}`;
      await admin`delete from auth.users where id = ${userId}`;
    }
    await closeDbForTests(); await admin?.end();
  });

  it.each(['gtm', 'ga4', 'gsc', 'matomo', 'posthog'] as const)('allows %s selection, activation and discovery at the full ad limit', async provider => {
    const selectionId = randomUUID();
    const connectionId = await upsertProviderConnection({ organizationId: principal.organizationId, userId, provider, credential: provider === 'matomo' ? { url: 'https://analytics.example.test', tokenAuth: 'local-matomo-fixture' } : provider === 'posthog' ? { region: 'eu' as const, projectIds: ['101', '102'], scopes: ['project:read'], grantId: 'local-posthog-grant', accessToken: 'local-posthog-access', refreshToken: 'local-posthog-refresh', expiresAt: 4102444800 } : { refreshToken: 'local-analytics-fixture' }, selectionId });
    const ids = provider === 'gsc' ? ['sc-domain:example.test', 'https://example.test/'] : ['101', '102'];
    const accounts = ids.map(id => ({ provider, id, name: 'Local analytics fixture' }));
    await stageAccountSelection({ principal, id: selectionId, connectionId, provider, accounts, returnPath: '/dashboard/analytics' });
    const saved = await saveAccountSelection(principal, selectionId, accounts.map(account => account.id), undefined, { maxActiveAccounts: 2, currentPlan: 'Free', currentPlanId: 'reader' });
    expect(saved.returnPath).toContain('/dashboard/analytics?');
    const toggle = (enabled: boolean) => setOrganizationAdAccountEnabled({ principal, provider, accountId: ids[0]!, enabled, maxActiveAccounts: 2, currentPlan: 'Free', recommendedPlan: 'operator' });
    await toggle(false); await toggle(true);
    expect(await syncDiscoveredAccounts({ organizationId: principal.organizationId, connectionId, provider, accounts, maxActiveAccounts: 2 })).toHaveLength(2);
    expect(await organizationActiveAccounts(principal.organizationId)).toBe(2);
    expect(await getOrganizationUsage(principal.organizationId)).toMatchObject({ enabledAccounts: 2 });
    expect((await listOrganizationProjects(userId, principal.organizationId)).find(project => project.id === principal.organizationId)?.enabledAccounts).toBe(2);
    await expect(setOrganizationAdAccountEnabled({ principal, provider: 'google', accountId: '3', enabled: true, maxActiveAccounts: 2, currentPlan: 'Free', recommendedPlan: 'operator' })).rejects.toMatchObject({ code: 'PLAN_LIMIT' });
    await expect(admin`update public.organization_ad_accounts set enabled = true where organization_id = ${principal.organizationId} and provider = 'google' and account_id = '3'`).rejects.toThrow('Organization active account limit');
  });

  it('requires an available advertising slot to enable a Gravity advertiser', async () => {
    const selectionId = randomUUID(), provider = 'gravity' as const;
    const connectionId = await upsertProviderConnection({ organizationId: principal.organizationId, userId, provider, credential: { apiKey: 'local-fixture' }, selectionId });
    const account = { provider, id: 'fixture-advertiser', name: 'Local advertiser' };
    await stageAccountSelection({ principal, id: selectionId, connectionId, provider, accounts: [account], returnPath: '/dashboard/connections' });
    const limit = { maxActiveAccounts: 2, currentPlan: 'Free', currentPlanId: 'reader' } as const;
    await expect(saveAccountSelection(principal, selectionId, [account.id], undefined, limit)).rejects.toMatchObject({ code: 'PLAN_LIMIT' });
    expect(await organizationActiveAccounts(principal.organizationId)).toBe(2);
    await saveAccountSelection(principal, selectionId, [account.id]);
    await expect(admin`update public.organization_ad_accounts set enabled = true where organization_id = ${principal.organizationId} and provider = 'gravity'`).rejects.toThrow('Organization active account limit');
  });

  it('preserves analytics on downgrade across projects while limiting only advertising accounts', async () => {
    for (const provider of ['gtm', 'ga4', 'gsc', 'matomo'] as const) {
      const connectionId = await upsertProviderConnection({ organizationId: sibling, userId, provider, credential: provider === 'matomo' ? { url: 'https://sibling.example.test', tokenAuth: 'local-matomo-fixture' } : { refreshToken: 'local-sibling-fixture' } });
      await admin`insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, enabled)
        values (${sibling}, ${connectionId}, ${provider}, ${provider === 'gsc' ? 'sc-domain:sibling.test' : '103'}, 'Sibling analytics', true)`;
    }
    await admin`update public.organization_subscriptions set plan = 'agency', status = 'active' where organization_id = ${principal.organizationId}`;
    await admin`update public.organization_ad_accounts set enabled = true where organization_id = ${principal.organizationId} and provider = 'google'`;
    await db().begin(sql => applyOrganizationPlanLimits(sql, principal.organizationId, 'reader'));
    const [counts] = await admin`select count(*) filter (where provider = 'google' and enabled)::int as ads,
      count(*) filter (where provider in ('gtm', 'ga4', 'gsc', 'matomo') and enabled)::int as analytics from public.organization_ad_accounts
      where organization_id in (${principal.organizationId}, ${sibling})`;
    expect(counts).toMatchObject({ ads: 2, analytics: 12 });
    expect(await organizationActiveAccounts(sibling)).toBe(2);
    expect(await getOrganizationUsage(sibling)).toMatchObject({ enabledAccounts: 2 });
  });

  it('keeps a legacy third slot for reporting across projects, including after downgrade', async () => {
    const group = principal.organizationId;
    await admin`insert into private.legacy_free_reporting (organization_group_id) values (${group})`;
    const connectionId = await upsertProviderConnection({ organizationId: sibling, userId, provider: 'google', credential: { refreshToken: 'local-fixture' } });
    await admin`insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, enabled)
      values (${sibling}, ${connectionId}, 'google', 'legacy', 'Legacy fixture', true)`;
    const legacy = async () => (await listOrganizationAdAccounts(sibling)).find(row => row.accountId === 'legacy');
    expect((await legacy())?.reportingOnly).toBe(false);
    await admin`update public.organization_subscriptions set plan = 'reader' where organization_id = ${group}`;
    await db().begin(sql => applyOrganizationPlanLimits(sql, group, 'reader'));
    expect((await getOrganizationEntitlement(sibling)).plan.maxActiveAccounts).toBe(3);
    expect(await legacy()).toMatchObject({ enabled: true, reportingOnly: true });
    await expect(admin`update public.organization_ad_accounts set enabled = true where organization_id = ${group} and provider = 'google' and account_id = '3'`).rejects.toThrow('Organization active account limit');
    await admin`update public.organization_ad_accounts set enabled = false where organization_id = ${group} and provider = 'google' and account_id = '0'`;
    expect((await legacy())?.reportingOnly).toBe(false);
  });

  it('clears site grants when a Matomo instance changes and preserves them for token rotation', async () => {
    const connect = (url: string, tokenAuth: string) => upsertProviderConnection({ organizationId: sibling, userId,
      provider: 'matomo', credential: { url, tokenAuth }, selectionId: randomUUID() });
    const sites = () => admin`select account_id, enabled from public.organization_ad_accounts
      where organization_id = ${sibling} and provider = 'matomo' and account_id = '51'`;
    const connectionId = await connect('https://sibling.example.test', 'first');
    await admin`insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, enabled)
      values (${sibling}, ${connectionId}, 'matomo', '51', 'Selected site', true)`;
    await connect('https://sibling.example.test', 'rotated');
    expect(await sites()).toHaveLength(1);
    await connect('https://another.example.test', 'other-instance');
    expect(await sites()).toHaveLength(0);
  });

  it('disconnects the rotated grant and preserves a replacement when an old disconnect arrives late', async () => {
    const grant = { url: 'https://analytics.example.test', clientId: 'client', clientSecret: 'local-secret', grantId: randomUUID(), accessToken: 'old', refreshToken: 'old-refresh', expiresAt: 1 };
    const connect = (credential: typeof grant) => upsertProviderConnection({ organizationId: sibling, userId, provider: 'matomo', credential });
    const connectionId = await connect(grant);
    const before = { ...grant, connectionId };
    const token = hostedAccessToken(sibling, 'matomo', before, async () => ({ accessToken: 'new', refreshToken: 'new-refresh', expiresAt: Date.now() / 1000 + 3600 }));
    expect(await token()).toBe('new');
    await expect(disconnectHostedConnection(sibling, 'matomo', before, async current => {
      expect(current).toMatchObject({ refreshToken: 'new-refresh' }); throw new Error('Provider unavailable');
    })).rejects.toThrow(/Provider unavailable/);
    const replacement = { ...grant, grantId: randomUUID() };
    expect(await connect(replacement)).toBe(connectionId);
    await expect(disconnectHostedConnection(sibling, 'matomo', before)).rejects.toThrow(/connection changed/);
    expect(await loadProviderCredential(sibling, 'matomo')).toMatchObject({ grantId: replacement.grantId });
    expect(await disconnectHostedConnection(sibling, 'matomo', { ...replacement, connectionId })).toBe(false);
    expect(await loadProviderCredential(sibling, 'matomo')).toBeUndefined();
  });

  it('serializes Microsoft refresh across runtimes and refuses a replaced grant', async () => {
    const legacy = { refreshToken: 'initial', clientId: 'fixture' };
    const connect = (credential: typeof legacy) => upsertProviderConnection({ organizationId: sibling, userId, provider: 'microsoft', credential });
    const connectionId = await connect(legacy);
    let exchanges = 0;
    const runtime = () => hostedAccessToken(sibling, 'microsoft', { ...microsoftGrant(legacy), connectionId }, async token => {
      expect(token).toBe('initial');
      exchanges++;
      return { accessToken: 'new', refreshToken: 'rotated', expiresAt: Date.now() / 1000 + 3600 };
    });
    expect(await Promise.all([runtime()(), runtime()()])).toEqual(['new', 'new']);
    expect(exchanges).toBe(1);
    expect(await loadProviderCredential(sibling, 'microsoft')).toMatchObject({ refreshToken: 'rotated', clientId: 'fixture' });
    const stale = runtime();
    await connect({ ...legacy, refreshToken: 'replacement' });
    await expect(stale()).rejects.toThrow(/grant changed/);
    expect(exchanges).toBe(1);
  });
});
