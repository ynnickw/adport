import 'server-only';
import catalog from './billing/plan-catalog.json';
import type postgres from 'postgres';
import { usesAdAccountSlot } from './connections/providers';
import { readRejected } from './connections/read-health';
import { randomBytes } from 'node:crypto';
import type { Policy } from '@adport/core';
import { policySchema } from '@adport/core';
import { db } from '@/lib/db';
import { HttpError } from '@/lib/http';
import { decryptSecret, digestApiKey, digestState, encryptSecret } from '@/lib/crypto';
import { PlanLimitError, type UpgradePlanId } from './billing/plan-limit';
import { capturePlanLimitReached } from './product-analytics/plan-limit-analytics';
import { lockProjectOrganization } from './organizations/member-capacity';
import { type CloudProvider, type OAuthGrantOptions, type OAuthProvider, type ProviderCredentialMap, type StoredProviderCredential, type TenantPrincipal } from './types';
import { recordAudit } from './operation-stores';
export {
  recordAudit, PostgresPendingStore, PostgresAuditStore, PostgresFindingsStore,
  listPendingOperations, countPendingOperations, type PendingOperationRow,
} from './operation-stores';

interface MembershipRow {
  organizationId: string;
  role: TenantPrincipal['role'];
}

export async function resolveMembership(userId: string, requestedOrganizationId?: string, sql: postgres.Sql | postgres.TransactionSql = db()): Promise<MembershipRow> {
  const rows = requestedOrganizationId
    ? await sql<MembershipRow[]>`
        select organization_id, role
        from private.project_memberships
        where user_id = ${userId} and organization_id = ${requestedOrganizationId}
        limit 1
      `
    : await sql<MembershipRow[]>`
        select access.organization_id, access.role
        from private.project_memberships access
        join public.organizations project on project.id = access.organization_id
        join public.organization_groups company on company.id = project.organization_group_id
        where access.user_id = ${userId}
        order by company.created_at, company.id, (project.id = company.default_project_id) desc, project.created_at, project.id
        limit 1
      `;
  const membership = rows[0];
  if (!membership) throw new HttpError('You do not have access to this organization.', 403);
  return membership;
}

export async function requireProjectAdminAccess(userId: string | undefined, projectId: string, sql: postgres.TransactionSql): Promise<void> {
  if (!userId) throw new HttpError('Owner or admin access is required.', 403);
  const { role } = await resolveMembership(userId, projectId, sql);
  if (role !== 'owner' && role !== 'admin') throw new HttpError('Owner or admin access is required.', 403);
}

export async function getOrganizationPolicy(organizationId: string, sql: postgres.Sql | postgres.TransactionSql = db()): Promise<Policy> {
  const rows = await sql<Array<{ policy: unknown }>>`
    select policy from public.organization_settings where organization_id = ${organizationId}
  `;
  return policySchema.parse(rows[0]?.policy ?? {});
}

export async function createOAuthTransaction(input: OAuthGrantOptions & {
  organizationId: string;
  userId: string;
  provider: OAuthProvider;
  state: string;
  verifier: string;
  returnPath?: string;
}): Promise<void> {
  const aad = `oauth:${input.organizationId}:${input.userId}:${input.provider}`;
  await db()`
    insert into private.oauth_transactions
      (organization_id, user_id, provider, state_hash, verifier_ciphertext, return_path, expires_at)
    values
      (${input.organizationId}, ${input.userId}, ${input.provider}, ${digestState(input.state)},
       ${encryptSecret({ verifier: input.verifier, ...(input.provider === 'gravity' ? { gravityAccess: input.gravityAccess } : {}), ...(input.provider === 'matomo' ? { matomoApplication: input.matomoApplication } : {}), ...(input.provider === 'posthog' ? { posthogRegion: input.posthogRegion } : {}), ...(input.provider === 'google' && input.googleDataManager ? { googleDataManager: true } : {}), ...(input.provider === 'reddit' && input.redditConversions ? { redditConversions: true } : {}), ...(input.provider === 'pinterest' && input.pinterestPinManagement ? { pinterestPinManagement: true } : {}), ...(input.provider === 'pinterest' && input.pinterestSecretPins ? { pinterestSecretPins: true } : {}), ...(input.provider === 'pinterest' && input.pinterestCatalogManagement ? { pinterestCatalogManagement: true } : {}) }, aad)}, ${input.returnPath ?? '/dashboard/connections'}, now() + interval '10 minutes')
  `;
}

export async function consumeOAuthTransaction(provider: OAuthProvider, state: string, userId: string): Promise<OAuthGrantOptions & {
  organizationId: string;
  verifier: string;
  returnPath: string;
}> {
  return db().begin(async (sql) => {
    const rows = await sql<Array<{
      id: string;
      organizationId: string;
      userId: string;
      verifierCiphertext: string;
      returnPath: string;
      expiresAt: Date;
      consumedAt: Date | null;
    }>>`
      select id, organization_id, user_id, verifier_ciphertext, return_path, expires_at, consumed_at
      from private.oauth_transactions
      where state_hash = ${digestState(state)} and provider = ${provider}
      for update
    `;
    const transaction = rows[0];
    if (!transaction || transaction.userId !== userId || transaction.consumedAt || transaction.expiresAt.getTime() <= Date.now()) {
      throw new Error('OAuth state is invalid, expired, or already used.');
    }
    await sql`update private.oauth_transactions set consumed_at = now() where id = ${transaction.id}`;
    const aad = `oauth:${transaction.organizationId}:${userId}:${provider}`;
    const secret = decryptSecret<OAuthGrantOptions & { verifier: string }>(transaction.verifierCiphertext, aad);
    return { organizationId: transaction.organizationId, verifier: secret.verifier, returnPath: transaction.returnPath, ...(provider === 'gravity' ? { gravityAccess: secret.gravityAccess } : {}), ...(provider === 'matomo' ? { matomoApplication: secret.matomoApplication } : {}), ...(provider === 'posthog' ? { posthogRegion: secret.posthogRegion } : {}), ...(provider === 'google' && secret.googleDataManager === true ? { googleDataManager: true } : {}), ...(provider === 'reddit' && secret.redditConversions === true ? { redditConversions: true } : {}), ...(provider === 'pinterest' && secret.pinterestPinManagement === true ? { pinterestPinManagement: true } : {}), ...(provider === 'pinterest' && secret.pinterestSecretPins === true ? { pinterestSecretPins: true } : {}), ...(provider === 'pinterest' && secret.pinterestCatalogManagement === true ? { pinterestCatalogManagement: true } : {}) };
  });
}

export async function loadProviderCredential<P extends CloudProvider>(
  organizationId: string,
  provider: P,
): Promise<(ProviderCredentialMap[P] & { connectionId: string }) | undefined> {
  const rows = await db()<Array<{ connectionId: string; ciphertext: string }>>`
    select connection_id, ciphertext
    from private.provider_credentials
    where organization_id = ${organizationId} and provider = ${provider}
    limit 1
  `;
  const row = rows[0];
  if (!row) return undefined;
  return {
    connectionId: row.connectionId,
    ...decryptSecret<ProviderCredentialMap[P]>(row.ciphertext, `connection:${organizationId}:${provider}`),
  };
}

export async function loadProviderCredentials(organizationId: string, sql: postgres.Sql | postgres.TransactionSql = db()): Promise<Partial<{
  [P in CloudProvider]: ProviderCredentialMap[P] & { connectionId: string };
}>> {
  const rows = await sql<Array<{ connectionId: string; provider: CloudProvider; ciphertext: string }>>`
    select credential.connection_id, credential.provider, credential.ciphertext
    from private.provider_credentials credential
    join public.connections connection on connection.id = credential.connection_id
    where credential.organization_id = ${organizationId} and connection.status = 'connected'
      and connection.account_selection_id is null
  `;
  const credentials: Partial<Record<CloudProvider, StoredProviderCredential & { connectionId: string }>> = {};
  for (const row of rows) {
    credentials[row.provider] = {
      connectionId: row.connectionId,
      ...decryptSecret<StoredProviderCredential>(row.ciphertext, `connection:${organizationId}:${row.provider}`),
    };
  }
  return credentials as Partial<{ [P in CloudProvider]: ProviderCredentialMap[P] & { connectionId: string } }>;
}

export async function removeProviderConnection(
  organizationId: string,
  provider: CloudProvider,
  connectionId: string,
): Promise<boolean> {
  const rows = await db()<Array<{ id: string }>>`
    delete from public.connections
    where id = ${connectionId} and organization_id = ${organizationId} and provider = ${provider}
    returning id
  `;
  return rows.length === 1;
}

export async function removeUnactivatedProviderConnection(principal: TenantPrincipal, provider: CloudProvider): Promise<boolean> {
  return db().begin(async sql => {
    await lockProjectOrganization(principal.organizationId, sql);
    await requireProjectAdminAccess(principal.userId, principal.organizationId, sql);
    const rows = await sql`delete from public.connections connection
      where connection.organization_id = ${principal.organizationId} and connection.provider = ${provider}
        and connection.account_selection_id is not null
        and not exists (select 1 from private.provider_credentials where connection_id = connection.id)
      returning id`;
    return rows.length === 1;
  });
}

export async function createApiKey(input: {
  organizationId: string;
  userId: string;
  name: string;
  scopes: string[];
}): Promise<{ id: string; key: string; prefix: string }> {
  const key = `adp_${randomBytes(32).toString('base64url')}`;
  const prefix = key.slice(0, 12);
  return db().begin(async (sql) => {
    await lockProjectOrganization(input.organizationId, sql);
    await requireProjectAdminAccess(input.userId, input.organizationId, sql);
    const rows = await sql<Array<{ id: string }>>`
      insert into public.api_keys (organization_id, name, key_prefix, secret_hash, scopes, created_by)
      values (${input.organizationId}, ${input.name}, ${prefix}, ${digestApiKey(key)}, ${input.scopes}, ${input.userId})
      returning id
    `;
    const id = rows[0]!.id;
    await recordAudit({ organizationId: input.organizationId, userId: input.userId, scopes: [] },
      { event: 'api_key_created', provider: 'cloud', tool: 'api_key_create', accountId: '*', summary: `Created API key ${prefix}…` }, sql);
    return { id, key, prefix };
  });
}

export async function authenticateApiKey(key: string): Promise<TenantPrincipal | undefined> {
  if (!/^adp_[A-Za-z0-9_-]{40,}$/.test(key)) return undefined;
  const rows = await db()<Array<{
    id: string;
    organizationId: string;
    scopes: string[];
    expiresAt: Date | null;
  }>>`
    select key.id, key.organization_id, key.scopes, key.expires_at
    from public.api_keys key
    join public.organizations project on project.id = key.organization_id
    where key.secret_hash = ${digestApiKey(key)} and key.revoked_at is null and project.archived_at is null
    limit 1
  `;
  const found = rows[0];
  if (!found || (found.expiresAt && found.expiresAt.getTime() <= Date.now())) return undefined;
  await db()`update public.api_keys set last_used_at = now() where id = ${found.id}`;
  return { organizationId: found.organizationId, apiKeyId: found.id, scopes: found.scopes };
}

export async function revokeApiKey(principal: TenantPrincipal, id: string): Promise<boolean> {
  return db().begin(async (sql) => {
    const rows = await sql<Array<{ id: string }>>`
      update public.api_keys set revoked_at = now()
      where id = ${id} and organization_id = ${principal.organizationId} and revoked_at is null
      returning id
    `;
    if (rows.length) {
      await recordAudit(principal,
        { event: 'api_key_revoked', provider: 'cloud', tool: 'api_key_revoke', accountId: '*', summary: `Revoked API key ${id}` }, sql);
    }
    return rows.length === 1;
  });
}

export async function enforceRateLimit(subject: string, limit = 120): Promise<boolean> {
  const subjectHash = digestState(subject);
  const rows = await db()<Array<{ requestCount: number }>>`
    insert into private.rate_limit_buckets (subject_hash, window_start, request_count)
    values (${subjectHash}, date_trunc('minute', now()), 1)
    on conflict (subject_hash, window_start) do update
      set request_count = private.rate_limit_buckets.request_count + 1
      where private.rate_limit_buckets.request_count < ${limit}
    returning request_count
  `;
  if (Math.random() < 0.01) {
    await db()`delete from private.rate_limit_buckets where window_start < now() - interval '10 minutes'`;
  }
  return rows.length === 1;
}

export interface ConnectionSummary {
  lastAccountRead?: Date | null;
  readRejected?: boolean;
  accountCounts?: { enabled: number; total: number };
  id: string;
  provider: CloudProvider;
  status: 'connected' | 'error' | 'revoked';
  externalLabel: string | null;
  lastError: string | null;
  scopes: string[];
  connectedAt: Date;
  lastVerifiedAt: Date | null;
  accountSelectionId: string | null;
  pendingReconnectId?: string | null;
  accountSelectionUnavailable?: boolean;
}

export async function listConnections(organizationId: string, selectionUserId?: string): Promise<ConnectionSummary[]> {
  return db()<ConnectionSummary[]>`
    select connection.id, connection.provider, connection.status, connection.external_label, connection.last_error,
      connection.scopes, connection.connected_at, connection.last_verified_at, connection.account_selection_id,
      (select max(a.read_succeeded_at) from public.organization_ad_accounts a
        where a.connection_id = connection.id and a.organization_id = connection.organization_id
          and a.enabled and a.read_succeeded_at >= connection.connected_at) as last_account_read,
      ${readRejected()} as read_rejected,
      (select json_build_object('enabled', count(*) filter (where a.enabled), 'total', count(*))
        from public.organization_ad_accounts a where a.connection_id = connection.id
          and a.organization_id = connection.organization_id) as account_counts,
      case when connection.account_selection_id is null then (
        select selection.id from private.provider_account_selections selection
        where selection.connection_id = connection.id and selection.expires_at > now()
          and selection.user_id = ${selectionUserId ?? null}::uuid
      ) end as pending_reconnect_id,
      connection.account_selection_id is not null and not exists (
        select 1 from private.provider_account_selections selection
        where selection.id = connection.account_selection_id and selection.connection_id = connection.id
          and selection.organization_id = connection.organization_id and selection.expires_at > now()
          and (${selectionUserId ?? null}::uuid is null or selection.user_id = ${selectionUserId ?? null}::uuid)
      ) as account_selection_unavailable
    from public.connections connection
    where connection.organization_id = ${organizationId}
    order by connection.connected_at asc
  `;
}

interface OrganizationAdAccount {
  organizationId: string;
  connectionId: string;
  provider: CloudProvider;
  accountId: string;
  name: string;
  currency: string | null;
  status: string | null;
  enabled: boolean;
  reportingOnly?: boolean;
  discoveredAt: Date;
  lastSeenAt: Date;
}

export async function listOrganizationAdAccounts(organizationId: string, sql: postgres.Sql | postgres.TransactionSql = db()): Promise<OrganizationAdAccount[]> {
  return sql<OrganizationAdAccount[]>`
    -- Rank across all projects in the same order as a billing downgrade.
    -- Compute this in the runtime snapshot so switching projects or credentials
    -- cannot give a legacy reporting slot its own editing allowance.
    with reporting_only as (
      select a.organization_id, a.provider, a.account_id
      from public.organizations current_project
      join public.organizations p on p.organization_group_id = current_project.organization_group_id
      join public.organization_ad_accounts a on a.organization_id = p.id
      where current_project.id = ${organizationId} and p.archived_at is null
        and a.enabled and private.provider_uses_ad_account_slot(a.provider)
        and not exists (select 1 from public.organization_subscriptions s
          where s.organization_id = p.organization_group_id and s.plan::text not in ('free', 'reader')
            and s.status in ('active', 'trialing', 'past_due'))
      order by a.discovered_at, a.provider, a.account_id, a.organization_id
      offset ${catalog.free.maxActiveAccounts}
    )
    select a.organization_id, a.connection_id, a.provider, a.account_id, a.name, a.currency, a.status,
      a.enabled, a.discovered_at, a.last_seen_at, r.account_id is not null as reporting_only
    from public.organization_ad_accounts a
    left join reporting_only r using (organization_id, provider, account_id)
    where a.organization_id = ${organizationId}
    order by a.provider, a.name, a.account_id
  `;
}

export async function loadEnabledAccountIds(organizationId: string, sql: postgres.Sql | postgres.TransactionSql = db()): Promise<Partial<Record<CloudProvider, Set<string>>>> {
  const rows = await sql<Array<{ provider: CloudProvider; accountId: string }>>`
    select account.provider, account.account_id from public.organization_ad_accounts account
    join public.connections connection on connection.id = account.connection_id
    where account.organization_id = ${organizationId} and account.enabled = true
      and connection.status = 'connected' and connection.account_selection_id is null
  `;
  const result: Partial<Record<CloudProvider, Set<string>>> = {};
  for (const row of rows) (result[row.provider] ??= new Set()).add(row.accountId);
  return result;
}

/** A tool request must use credentials and account scope from the same side of a reconnect. */
export async function loadProviderRuntimeState(organizationId: string) {
  return db().begin('isolation level repeatable read read only', async sql => {
    const [credentials, enabledAccountIds, inventory] = await Promise.all([
      loadProviderCredentials(organizationId, sql),
      loadEnabledAccountIds(organizationId, sql),
      listOrganizationAdAccounts(organizationId, sql),
    ]);
    return { credentials, enabledAccountIds, inventory };
  });
}

export async function setOrganizationAdAccountEnabled(input: {
  principal: TenantPrincipal;
  provider: CloudProvider;
  accountId: string;
  enabled: boolean;
  maxActiveAccounts: number | null;
  currentPlan: string;
  recommendedPlan: UpgradePlanId;
}): Promise<void> {
  if (!['owner', 'admin'].includes(input.principal.role ?? '')) throw new HttpError('Owner or admin access is required.', 403);
  await db().begin(async (sql) => {
    await lockProjectOrganization(input.principal.organizationId, sql);
    await requireProjectAdminAccess(input.principal.userId, input.principal.organizationId, sql);
    const connections = await sql<Array<{ accountSelectionId: string | null; status: string }>>`
      select account_selection_id, status from public.connections
      where organization_id = ${input.principal.organizationId} and provider = ${input.provider} for update
    `;
    if (input.enabled && (connections[0]?.accountSelectionId || connections[0]?.status !== 'connected')) {
      throw new HttpError('Finish account selection or re-authorize this provider before enabling agent access.', 409);
    }
    const rows = await sql<Array<{ enabled: boolean; name: string }>>`
      select enabled, name from public.organization_ad_accounts
      where organization_id = ${input.principal.organizationId} and provider = ${input.provider} and account_id = ${input.accountId}
      for update
    `;
    const account = rows[0];
    if (!account) throw new HttpError('Ad account was not found in this organization.', 404);
    if (input.enabled && !account.enabled && usesAdAccountSlot(input.provider) && input.maxActiveAccounts !== null) {
      const totals = await sql<Array<{ count: number }>>`
        select count(*)::int as count from public.organization_ad_accounts account
        join public.organizations project on project.id = account.organization_id
        where project.organization_group_id = (select organization_group_id from public.organizations where id = ${input.principal.organizationId})
          and project.archived_at is null and account.enabled = true
          and private.provider_uses_ad_account_slot(account.provider)
      `;
      if ((totals[0]?.count ?? 0) >= input.maxActiveAccounts) {
        const error = new PlanLimitError({
          kind: 'active_accounts', currentPlan: input.currentPlan, recommendedPlan: input.recommendedPlan,
          message: `This plan supports ${input.maxActiveAccounts} active ad account${input.maxActiveAccounts === 1 ? '' : 's'}. Disable another account first, or compare plans to activate more.`,
        });
        capturePlanLimitReached(input.principal, error.details, 'dashboard');
        throw error;
      }
    }
    await sql`
      update public.organization_ad_accounts set enabled = ${input.enabled}
      where organization_id = ${input.principal.organizationId} and provider = ${input.provider} and account_id = ${input.accountId}
    `;
    await recordAudit(input.principal, {
      event: 'account_access_updated', provider: input.provider, tool: 'account_access_update', accountId: input.accountId,
      summary: `${input.enabled ? 'Enabled' : 'Disabled'} ${account.name} for agent access`, details: { enabled: input.enabled },
    }, sql);
  });
}
