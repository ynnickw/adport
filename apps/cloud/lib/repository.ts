import 'server-only';
import catalog from './billing/plan-catalog.json';
import type postgres from 'postgres';
import { accountKey } from './connections/account-scope';
import { PROVIDER_LABELS, usesAdAccountSlot } from './connections/providers';
import { randomBytes } from 'node:crypto';
import type {
  Account,
  ApprovalState,
  ApprovalStatus,
  AuditEntry,
  AuditFinding,
  FindingStatus,
  FindingsRepository,
  PendingOperation,
  Policy,
} from '@adport/core';
import { AdportError, approvableInDashboard, approvesInDashboard, hashOperation, policySchema, replacesPreview, requiresDashboardApproval, reviewWrite } from '@adport/core';
import { ADMIN_APPROVAL_NOTE, mayApprove } from '@/lib/brief/access';
import { db } from '@/lib/db';
import { decryptSecret, digestApiKey, digestState, encryptSecret } from '@/lib/crypto';
import { openPendingOperation, sealPendingOperation } from './runtime/pending-operation';
import { PlanLimitError, type UpgradePlanId } from './billing/plan-limit';
import { capturePlanLimitReached } from './product-analytics/plan-limit-analytics';
import { lockProjectOrganization } from './organizations/member-capacity';
import {
  credentialSubjectDigest,
  type CloudProvider,
  type MatomoApplication,
  type OAuthProvider,
  type ProviderCredentialMap,
  type StoredGoogleCredential,
  type StoredProviderCredential,
  type TenantPrincipal,
} from './types';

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
  if (!membership) throw new Error('You do not have access to this organization.');
  return membership;
}

export async function requireProjectAdminAccess(userId: string | undefined, projectId: string, sql: postgres.TransactionSql): Promise<void> {
  if (!userId) throw new Error('Owner or admin access is required.');
  const { role } = await resolveMembership(userId, projectId, sql);
  if (role !== 'owner' && role !== 'admin') throw new Error('Owner or admin access is required.');
}

export async function getOrganizationPolicy(organizationId: string): Promise<Policy> {
  const rows = await db()<Array<{ policy: unknown }>>`
    select policy from public.organization_settings where organization_id = ${organizationId}
  `;
  return policySchema.parse(rows[0]?.policy ?? {});
}

export async function createOAuthTransaction(input: {
  organizationId: string;
  userId: string;
  provider: OAuthProvider;
  state: string;
  verifier: string;
  returnPath?: string;
  matomoApplication?: MatomoApplication;
  posthogRegion?: 'us' | 'eu';
  gravityAccess?: 'read' | 'write' | 'spend';
  googleDataManager?: boolean;
  redditConversions?: boolean;
  pinterestPinManagement?: boolean;
  pinterestSecretPins?: boolean;
  pinterestCatalogManagement?: boolean;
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

export async function consumeOAuthTransaction(provider: OAuthProvider, state: string, userId: string): Promise<{
  organizationId: string;
  verifier: string;
  returnPath: string;
  matomoApplication?: MatomoApplication;
  posthogRegion?: 'us' | 'eu';
  gravityAccess?: 'read' | 'write' | 'spend';
  googleDataManager?: boolean;
  redditConversions?: boolean;
  pinterestPinManagement?: boolean;
  pinterestSecretPins?: boolean;
  pinterestCatalogManagement?: boolean;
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
    const secret = decryptSecret<{ verifier: string; gravityAccess?: 'read' | 'write' | 'spend'; matomoApplication?: MatomoApplication; posthogRegion?: 'us' | 'eu'; googleDataManager?: boolean; redditConversions?: boolean; pinterestPinManagement?: boolean; pinterestSecretPins?: boolean; pinterestCatalogManagement?: boolean }>(transaction.verifierCiphertext, aad);
    return { organizationId: transaction.organizationId, verifier: secret.verifier, returnPath: transaction.returnPath, ...(provider === 'gravity' ? { gravityAccess: secret.gravityAccess } : {}), ...(provider === 'matomo' ? { matomoApplication: secret.matomoApplication } : {}), ...(provider === 'posthog' ? { posthogRegion: secret.posthogRegion } : {}), ...(provider === 'google' && secret.googleDataManager === true ? { googleDataManager: true } : {}), ...(provider === 'reddit' && secret.redditConversions === true ? { redditConversions: true } : {}), ...(provider === 'pinterest' && secret.pinterestPinManagement === true ? { pinterestPinManagement: true } : {}), ...(provider === 'pinterest' && secret.pinterestSecretPins === true ? { pinterestSecretPins: true } : {}), ...(provider === 'pinterest' && secret.pinterestCatalogManagement === true ? { pinterestCatalogManagement: true } : {}) };
  });
}

export async function upsertGoogleConnection(input: {
  organizationId: string;
  userId: string;
  refreshToken: string;
  accessibleCustomerIds: string[];
  loginCustomerId?: string;
}): Promise<string> {
  return upsertProviderConnection({
    organizationId: input.organizationId,
    userId: input.userId,
    provider: 'google',
    credential: { refreshToken: input.refreshToken, loginCustomerId: input.loginCustomerId },
    externalSubject: input.accessibleCustomerIds.join(','),
    externalLabel: `${input.accessibleCustomerIds.length} accessible Google Ads account(s)`,
    scopes: ['https://www.googleapis.com/auth/adwords'],
  });
}

export async function upsertProviderConnection<P extends CloudProvider>(input: {
  organizationId: string;
  userId: string;
  provider: P;
  credential: ProviderCredentialMap[P];
  externalSubject?: string;
  externalLabel?: string;
  scopes?: string[];
  selectionId?: string;
}): Promise<string> {
  return db().begin(async (sql) => {
    await lockProjectOrganization(input.organizationId, sql);
    await requireProjectAdminAccess(input.userId, input.organizationId, sql);
    const rows = await sql<Array<{ id: string }>>`
      insert into public.connections
        (organization_id, provider, status, external_subject, external_label, scopes, connected_by, last_verified_at, last_error, revoked_at, account_selection_id)
      values
        (${input.organizationId}, ${input.provider}, 'connected', ${input.externalSubject ?? null},
         ${input.externalLabel ?? `${input.provider} connection`},
         ${input.scopes ?? []}, ${input.userId}, now(), null, null, ${input.selectionId ?? null})
      on conflict (organization_id, provider) do update set
        status = 'connected',
        external_subject = excluded.external_subject,
        external_label = excluded.external_label,
        scopes = excluded.scopes,
        connected_by = excluded.connected_by,
        connected_at = now(),
        last_verified_at = now(),
        last_error = null,
        account_selection_id = excluded.account_selection_id,
        revoked_at = null
      returning id
    `;
    const connectionId = rows[0]!.id;
    await sql`delete from private.provider_account_selections where connection_id = ${connectionId}`;
    const aad = `connection:${input.organizationId}:${input.provider}`;
    if (input.provider === 'matomo' && 'url' in input.credential) {
      // Site IDs are local to an instance. A different instance needs a fresh site selection.
      const [previous] = await sql<Array<{ ciphertext: string }>>`
        select ciphertext from private.provider_credentials where connection_id = ${connectionId}`;
      if (previous && decryptSecret<ProviderCredentialMap['matomo']>(previous.ciphertext, aad).url !== input.credential.url) {
        await sql`delete from public.organization_ad_accounts where organization_id = ${input.organizationId}
          and connection_id = ${connectionId} and provider = 'matomo'`;
      }
    }
    await sql`
      insert into private.provider_credentials (connection_id, organization_id, provider, ciphertext, subject_digest)
      values (${connectionId}, ${input.organizationId}, ${input.provider}, ${encryptSecret(input.credential, aad)},
        ${credentialSubjectDigest(input.provider, input.credential)})
      on conflict (connection_id) do update set ciphertext = excluded.ciphertext, subject_digest = excluded.subject_digest,
        key_version = 1, updated_at = now()
    `;
    return connectionId;
  });
}

export async function loadGoogleCredential(organizationId: string): Promise<(StoredGoogleCredential & { connectionId: string }) | undefined> {
  return loadProviderCredential(organizationId, 'google');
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

export async function loadProviderCredentials(organizationId: string, includePendingSelection = false, sql: postgres.Sql | postgres.TransactionSql = db()): Promise<Partial<{
  [P in CloudProvider]: ProviderCredentialMap[P] & { connectionId: string };
}>> {
  const rows = await sql<Array<{ connectionId: string; provider: CloudProvider; ciphertext: string }>>`
    select credential.connection_id, credential.provider, credential.ciphertext
    from private.provider_credentials credential
    join public.connections connection on connection.id = credential.connection_id
    where credential.organization_id = ${organizationId} and connection.status = 'connected'
      and (${includePendingSelection} or connection.account_selection_id is null)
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

export async function updateProviderCredential<P extends CloudProvider>(
  organizationId: string,
  provider: P,
  credential: ProviderCredentialMap[P],
  selectionId?: string,
): Promise<void> {
  const rows = await db()<Array<{ connectionId: string }>>`
    update private.provider_credentials
    set ciphertext = ${encryptSecret(credential, `connection:${organizationId}:${provider}`)}, updated_at = now()
    where organization_id = ${organizationId} and provider = ${provider}
      and (${selectionId ?? null}::uuid is null or exists (
        select 1 from public.connections connection where connection.id = private.provider_credentials.connection_id
          and connection.account_selection_id = ${selectionId ?? null}::uuid
      ))
    returning connection_id
  `;
  if (rows.length !== 1) throw new Error(`No ${provider} connection exists for credential rotation.`);
}

export async function setConnectionVerification(
  organizationId: string,
  provider: CloudProvider,
  result: { ok: true; label: string; subject?: string } | { ok: false; error: string },
  selectionId?: string,
): Promise<void> {
  if (result.ok) {
    await db()`
      update public.connections set status = 'connected', external_label = ${result.label},
        external_subject = ${result.subject ?? null}, last_verified_at = now(), last_error = null, revoked_at = null
      where organization_id = ${organizationId} and provider = ${provider}
        and (${selectionId ?? null}::uuid is null or account_selection_id = ${selectionId ?? null}::uuid)
    `;
  } else {
    await db()`
      update public.connections set status = 'error', last_error = ${result.error}, last_verified_at = now()
      where organization_id = ${organizationId} and provider = ${provider}
        and (${selectionId ?? null}::uuid is null or account_selection_id = ${selectionId ?? null}::uuid)
    `;
  }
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

export async function removeGoogleConnection(organizationId: string, connectionId: string): Promise<boolean> {
  return removeProviderConnection(organizationId, 'google', connectionId);
}

export async function recordAudit(
  principal: TenantPrincipal,
  entry: {
    event: AuditEntry['event'] | 'connected' | 'revoked' | 'api_key_created' | 'api_key_revoked'
      | 'member_invited' | 'member_role_updated' | 'member_removed' | 'settings_updated' | 'deletion_requested'
      | 'subscription_updated' | 'account_access_updated';
    provider: string;
    tool: string;
    accountId: string;
    pendingId?: string;
    summary: string;
    details?: unknown;
  },
  sql: postgres.Sql | postgres.TransactionSql = db(),
): Promise<void> {
  await sql`
    insert into public.audit_events
      (organization_id, actor_user_id, api_key_id, event, provider, tool, account_id, pending_id, summary, details)
    values
      (${principal.organizationId}, ${principal.userId ?? null}, ${principal.apiKeyId ?? null}, ${entry.event},
       ${entry.provider}, ${entry.tool}, ${entry.accountId}, ${entry.pendingId ?? null}, ${entry.summary},
       ${entry.details === undefined ? null : db().json(entry.details as never)})
  `;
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
    await sql`
      insert into public.audit_events
        (organization_id, actor_user_id, event, provider, tool, account_id, summary)
      values (${input.organizationId}, ${input.userId}, 'api_key_created', 'cloud', 'api_key_create', '*',
        ${`Created API key ${prefix}…`})
    `;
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
      await sql`
        insert into public.audit_events
          (organization_id, actor_user_id, api_key_id, event, provider, tool, account_id, summary)
        values (${principal.organizationId}, ${principal.userId ?? null}, ${principal.apiKeyId ?? null},
          'api_key_revoked', 'cloud', 'api_key_revoke', '*', ${`Revoked API key ${id}`})
      `;
    }
    return rows.length === 1;
  });
}

export async function enforceRateLimit(subject: string, limit = 120, windowSeconds = 60): Promise<boolean> {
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
    await db()`delete from private.rate_limit_buckets where window_start < now() - (${windowSeconds * 10} * interval '1 second')`;
  }
  return rows.length === 1;
}

export class PostgresPendingStore {
  constructor(private readonly principal: TenantPrincipal, private readonly dashboardOperationId?: string) {}

  async put(operation: PendingOperation): Promise<void> {
    await db()`
      insert into public.pending_operations
        (id, organization_id, provider, operation_hash, operation, preview, created_by, created_at, expires_at)
      values
        (${operation.id}, ${this.principal.organizationId}, ${operation.provider}, ${operation.opHash},
         ${db().json(sealPendingOperation(this.principal.organizationId, operation.id, operation.op) as never)}, ${db().json(operation.preview as never)},
         ${this.principal.userId ?? null}, ${operation.createdAt}, ${operation.expiresAt})
    `;
  }

  async get(id: string): Promise<PendingOperation | undefined> {
    const rows = await db()<Array<{
      id: string;
      provider: string;
      operationHash: string;
      operation: unknown;
      preview: PendingOperation['preview'];
      createdAt: Date;
      expiresAt: Date;
    }>>`
      select id, provider, operation_hash, operation, preview, created_at, expires_at
      from public.pending_operations
      where id = ${id} and organization_id = ${this.principal.organizationId} and consumed_at is null
      limit 1
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      id: row.id,
      provider: row.provider,
      opHash: row.operationHash,
      op: openPendingOperation(this.principal.organizationId, row.id, row.operation),
      preview: row.preview,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
    };
  }

  async delete(id: string): Promise<void> {
    await db()`
      update public.pending_operations set consumed_at = now()
      where id = ${id} and organization_id = ${this.principal.organizationId}
    `;
  }

  /** Close a preview without applying it. The history keeps who declined it. */
  async decline(id: string): Promise<boolean> {
    return db().begin(async sql => {
      const [row] = await sql<Array<{ provider: string; operation: unknown; preview: PendingOperation['preview'] }>>`
        update public.pending_operations set consumed_at = clock_timestamp()
        where id = ${id} and organization_id = ${this.principal.organizationId} and consumed_at is null and expires_at > clock_timestamp()
        returning provider, operation, preview`;
      if (!row) return false;
      const { tool, accountId } = openPendingOperation(this.principal.organizationId, id, row.operation);
      await recordAudit(this.principal, { event: 'rejected', provider: row.provider, tool, accountId, pendingId: id, summary: `Declined: ${row.preview.summary}`,
        details: { phase: 'apply_failed', outcome: 'NOT_STARTED', declined: true } }, sql);
      return true;
    });
  }

  async unavailableReason(id: string, expectedHash: string): Promise<'expired' | 'used' | 'recorded' | 'declined' | undefined> {
    const [row] = await db()<Array<{ reason: 'expired' | 'used' | 'recorded' | 'declined' | null }>>`
      select case
        when exists (
          select 1 from public.audit_events a
          where a.pending_id = p.id and a.organization_id = p.organization_id and a.event = 'applied'
            and not coalesce(a.details ? 'change', false)
        ) then 'recorded'
        when exists (
          select 1 from public.audit_events a
          where a.pending_id = p.id and a.organization_id = p.organization_id and a.event = 'rejected' and a.details ? 'declined'
        ) then 'declined'
        when p.consumed_at < p.expires_at then 'used'
        when p.expires_at <= clock_timestamp() then 'expired'
      end as reason
      from public.pending_operations p
      where p.id = ${id} and p.organization_id = ${this.principal.organizationId}
        and p.operation_hash = ${expectedHash}
    `;
    return row?.reason ?? undefined;
  }

  async state(id: string): Promise<ApprovalStatus | undefined> {
    const [row] = await db()<Array<{ provider: string; operation: unknown; createdAt: Date; state: ApprovalState; unchanged: Pick<ApprovalStatus, 'outcome' | 'reason'> | null }>>`
      select provider, operation, created_at, (
        select jsonb_strip_nulls(jsonb_build_object('outcome', a.details->>'outcome', 'reason', a.details->>'reason')) from public.audit_events a
        where a.pending_id = p.id and a.organization_id = p.organization_id and a.details->>'phase' = 'apply_failed'
          and a.details->>'outcome' in ('REFUSED', 'NOT_STARTED') and not a.details ? 'change'
        order by a.id desc limit 1
      ) as unchanged, case
        when exists (
          select 1 from public.audit_events a
          where a.pending_id = p.id and a.organization_id = p.organization_id and a.event = 'applied'
            and not coalesce(a.details ? 'change', false)
        ) then 'applied'
        when p.consumed_at < p.expires_at then 'used'
        when p.expires_at <= clock_timestamp() then 'expired'
        else 'open'
      end as state
      from public.pending_operations p
      where p.id = ${id} and p.organization_id = ${this.principal.organizationId}
    `;
    if (!row) return undefined;
    if (row.state !== 'open') return { state: row.state, ...(row.state === 'used' ? row.unchanged : {}) };
    const newer = await db()<Array<{ id: string; operation: unknown }>>`
      select id, operation from public.pending_operations
      where organization_id = ${this.principal.organizationId} and provider = ${row.provider}
        and created_at > ${row.createdAt} and id <> ${id}
      order by created_at desc limit 50
    `;
    const operation = openPendingOperation(this.principal.organizationId, id, row.operation);
    return newer.some(item => replacesPreview(openPendingOperation(this.principal.organizationId, item.id, item.operation), operation)) ? { state: 'replaced' } : { state: 'open' };
  }

  async consume(id: string, expectedHash: string): Promise<boolean> {
    return db().begin(async sql => {
      // Serialize claims with changes to the project policy. A request already
      // revalidating at the provider must still honor a newly enabled rule.
      const [settings] = await sql<Array<{ policy: unknown }>>`
        select policy from public.organization_settings where organization_id = ${this.principal.organizationId} for share`;
      const [selected] = await sql<Array<{ operation: unknown; provider: string }>>`select operation, provider from public.pending_operations
        where id = ${id} and organization_id = ${this.principal.organizationId}
          and operation_hash = ${expectedHash} and consumed_at is null for update`;
      if (!selected) return false;
      const policy = policySchema.parse(settings?.policy ?? {});
      // Project rules need dashboard approval under every policy.
      if (approvesInDashboard(policy) || this.dashboardOperationId === id || selected.provider === 'brief') {
        const operation = openPendingOperation(this.principal.organizationId, id, selected.operation);
        if (requiresDashboardApproval(policy, operation) && this.dashboardOperationId !== id) {
          throw new AdportError('POLICY_VIOLATION', 'Approve this change in the Adport dashboard.');
        }
        if (this.dashboardOperationId === id && !mayApprove(policy, operation.tool, this.principal.role)) {
          throw new AdportError('POLICY_VIOLATION', ADMIN_APPROVAL_NOTE);
        }
        if (this.dashboardOperationId === id && hashOperation(operation, policy) !== expectedHash) {
          throw new AdportError('PENDING_MISMATCH', 'The project policy changed. Request a fresh preview.');
        }
      }
      // Check the deadline after acquiring the row lock, not before a wait.
      const rows = await sql`update public.pending_operations set consumed_at = clock_timestamp()
        where id = ${id} and organization_id = ${this.principal.organizationId}
          and operation_hash = ${expectedHash} and consumed_at is null and expires_at > clock_timestamp()
        returning id`;
      return rows.length === 1;
    });
  }

  async sweep(now = new Date()): Promise<void> {
    await db()`
      update public.pending_operations set consumed_at = ${now.toISOString()}
      where organization_id = ${this.principal.organizationId} and consumed_at is null and expires_at < ${now.toISOString()}
    `;
  }
}

export class PostgresAuditStore {
  constructor(private readonly principal: TenantPrincipal) {}

  async append(entry: Omit<AuditEntry, 'ts'>): Promise<void> {
    const starts = entry.details !== null && typeof entry.details === 'object' && 'budgets' in entry.details;
    if (!starts) return recordAudit(this.principal, entry);
    // Applies that raise a budget look for others that started before them. One
    // at a time, so an entry with a lower number is always visible by then.
    await db().begin(async sql => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`adport:budget-start:${this.principal.organizationId}`}, 0))`;
      await recordAudit(this.principal, entry, sql);
    });
  }
}

export class PostgresFindingsStore implements FindingsRepository {
  constructor(private readonly organizationId: string) {}

  async list(filter: { status?: FindingStatus; provider?: string } = {}): Promise<AuditFinding[]> {
    const rows = filter.status && filter.provider
      ? await db()<Array<{ finding: AuditFinding }>>`
          select finding from public.findings
          where organization_id = ${this.organizationId} and status = ${filter.status} and provider = ${filter.provider}
          order by case severity when 'critical' then 0 when 'warn' then 1 else 2 end, updated_at desc
        `
      : filter.status
        ? await db()<Array<{ finding: AuditFinding }>>`
            select finding from public.findings
            where organization_id = ${this.organizationId} and status = ${filter.status}
            order by case severity when 'critical' then 0 when 'warn' then 1 else 2 end, updated_at desc
          `
        : filter.provider
          ? await db()<Array<{ finding: AuditFinding }>>`
              select finding from public.findings
              where organization_id = ${this.organizationId} and provider = ${filter.provider}
              order by case severity when 'critical' then 0 when 'warn' then 1 else 2 end, updated_at desc
            `
          : await db()<Array<{ finding: AuditFinding }>>`
              select finding from public.findings
              where organization_id = ${this.organizationId}
              order by case severity when 'critical' then 0 when 'warn' then 1 else 2 end, updated_at desc
            `;
    return rows.map((row) => row.finding);
  }

  async get(id: string): Promise<AuditFinding | undefined> {
    const rows = await db()<Array<{ finding: AuditFinding }>>`
      select finding from public.findings
      where organization_id = ${this.organizationId} and id = ${id}
      limit 1
    `;
    return rows[0]?.finding;
  }

  async save(finding: AuditFinding): Promise<void> {
    await db()`
      insert into public.findings
        (organization_id, id, provider, status, severity, finding, created_at, updated_at)
      values
        (${this.organizationId}, ${finding.id}, ${finding.provider}, ${finding.status}, ${finding.severity},
         ${db().json(finding as never)}, ${finding.createdAt}, ${finding.updatedAt})
      on conflict (organization_id, id) do update set
        provider = excluded.provider,
        status = excluded.status,
        severity = excluded.severity,
        finding = excluded.finding,
        updated_at = excluded.updated_at
    `;
  }

  async setStatus(id: string, status: FindingStatus): Promise<AuditFinding> {
    const finding = await this.get(id);
    if (!finding) throw new Error(`Finding not found: ${id}`);
    const updated = { ...finding, status, updatedAt: new Date().toISOString() };
    await this.save(updated);
    return updated;
  }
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
      exists (select 1 from public.organization_ad_accounts a
        where a.connection_id = connection.id and a.organization_id = connection.organization_id and a.enabled
          and a.read_checked_at >= connection.connected_at and a.read_checked_at > now() - interval '24 hours'
          and a.read_status = 'reconnect') as read_rejected,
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

export interface OrganizationAdAccount {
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

/**
 * Replace a provider's discovered account inventory while preserving explicit
 * active selections. Newly discovered accounts remain inactive until an owner
 * or admin selects them; OAuth consent alone never expands agent access.
 */
export async function syncDiscoveredAccounts(input: {
  organizationId: string;
  connectionId: string;
  provider: CloudProvider;
  accounts: Account[];
  maxActiveAccounts: number | null;
}): Promise<string[]> {
  return db().begin(async (sql) => {
    const current = await sql<OrganizationAdAccount[]>`
      select organization_id, connection_id, provider, account_id, name, currency, status,
        enabled, discovered_at, last_seen_at
      from public.organization_ad_accounts
      where organization_id = ${input.organizationId} and provider = ${input.provider}
      for update
    `;
    const discoveredIds = new Set(input.accounts.map((account) => account.id));
    for (const row of current) {
      if (!discoveredIds.has(row.accountId)) {
        await sql`
          delete from public.organization_ad_accounts
          where organization_id = ${input.organizationId} and provider = ${input.provider} and account_id = ${row.accountId}
        `;
      }
    }
    for (const account of input.accounts) {
      await sql`
        insert into public.organization_ad_accounts
          (organization_id, connection_id, provider, account_id, name, currency, status)
        values
          (${input.organizationId}, ${input.connectionId}, ${input.provider}, ${account.id}, ${account.name || account.id},
           ${account.currency ?? null}, ${account.status ?? null})
        on conflict (organization_id, provider, account_id) do update set
          connection_id = excluded.connection_id,
          name = excluded.name,
          currency = excluded.currency,
          status = excluded.status,
          last_seen_at = now()
      `;
    }

    const refreshed = await sql<OrganizationAdAccount[]>`
      select organization_id, connection_id, provider, account_id, name, currency, status,
        enabled, discovered_at, last_seen_at
      from public.organization_ad_accounts
      where organization_id = ${input.organizationId} and provider = ${input.provider}
      order by enabled desc, discovered_at asc, account_id asc
      for update
    `;
    const otherRows = await sql<Array<{ count: number }>>`
      select count(*)::int as count from public.organization_ad_accounts
      where organization_id = ${input.organizationId} and provider <> ${input.provider} and enabled = true
        and private.provider_uses_ad_account_slot(provider)
    `;
    const available = !usesAdAccountSlot(input.provider) || input.maxActiveAccounts === null
      ? refreshed.length
      : Math.max(0, input.maxActiveAccounts - (otherRows[0]?.count ?? 0));
    const enabledIds = new Set(refreshed.filter((account) => account.enabled).slice(0, available).map((account) => account.accountId));
    for (const account of refreshed) {
      const enabled = enabledIds.has(account.accountId);
      if (account.enabled !== enabled) {
        await sql`
          update public.organization_ad_accounts set enabled = ${enabled}
          where organization_id = ${input.organizationId} and provider = ${input.provider} and account_id = ${account.accountId}
        `;
      }
    }
    return [...enabledIds];
  });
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
      loadProviderCredentials(organizationId, false, sql),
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
  if (!['owner', 'admin'].includes(input.principal.role ?? '')) throw new Error('Owner or admin access is required.');
  await db().begin(async (sql) => {
    await lockProjectOrganization(input.principal.organizationId, sql);
    await requireProjectAdminAccess(input.principal.userId, input.principal.organizationId, sql);
    const connections = await sql<Array<{ accountSelectionId: string | null; status: string }>>`
      select account_selection_id, status from public.connections
      where organization_id = ${input.principal.organizationId} and provider = ${input.provider} for update
    `;
    if (input.enabled && (connections[0]?.accountSelectionId || connections[0]?.status !== 'connected')) {
      throw new Error('Finish account selection or re-authorize this provider before enabling agent access.');
    }
    const rows = await sql<Array<{ enabled: boolean; name: string }>>`
      select enabled, name from public.organization_ad_accounts
      where organization_id = ${input.principal.organizationId} and provider = ${input.provider} and account_id = ${input.accountId}
      for update
    `;
    const account = rows[0];
    if (!account) throw new Error('Ad account was not found in this organization.');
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
    await sql`
      insert into public.audit_events
        (organization_id, actor_user_id, event, provider, tool, account_id, summary, details)
      values
        (${input.principal.organizationId}, ${input.principal.userId ?? null}, 'account_access_updated',
         ${input.provider}, 'account_access_update', ${input.accountId},
         ${`${input.enabled ? 'Enabled' : 'Disabled'} ${account.name} for agent access`},
         ${sql.json({ enabled: input.enabled } as never)})
    `;
  });
}

export interface PendingOperationRow {
  id: string;
  provider: string;
  operationHash: string;
  operation: Pick<PendingOperation['op'], 'tool' | 'accountId'> & Partial<Pick<PendingOperation['op'], 'kind'>>;
  preview: PendingOperation['preview'];
  createdBy: string | null;
  createdByName?: string | null;
  createdAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
  dashboardApproval?: 'ready' | 'stale';
  /** The accounts this change touches, by `accountKey`. */
  accounts?: Record<string, { name: string; currency: string | null }>;
}

/** What people call the accounts of these changes. A change stays readable without it. */
async function pendingAccounts(organizationId: string, targets: Array<{ provider: string; accountId: string }>): Promise<NonNullable<PendingOperationRow['accounts']>> {
  const wanted = new Set(targets.map(({ provider, accountId }) => accountKey(provider, accountId)));
  if (!wanted.size) return {};
  const rows = await db()<Array<{ provider: string; accountId: string; name: string; currency: string | null }>>`
    select provider, account_id, name, currency from public.organization_ad_accounts
    where organization_id = ${organizationId} and provider in ${db()([...new Set(targets.map(target => target.provider))])}
  `;
  return Object.fromEntries(rows.map(({ provider, accountId, name, currency }) => [accountKey(provider, accountId), { name, currency }] as const).filter(([key]) => wanted.has(key)));
}

export async function listPendingOperations(organizationId: string, limit = 50, options?: { policy: Policy; pendingId?: string }): Promise<PendingOperationRow[]> {
  const sql = db();
  const rows = await sql<Array<Omit<PendingOperationRow, 'operation'> & { operation: unknown }>>`
    select id, provider, operation_hash, operation, preview, created_by, created_at, expires_at, consumed_at,
      (select profile.display_name from public.profiles profile where profile.user_id = created_by) as created_by_name
    from public.pending_operations
    where organization_id = ${organizationId} and consumed_at is null and expires_at > now()
      ${options?.pendingId ? sql`and id = ${options.pendingId}` : sql``}
    order by created_at desc
    limit ${limit}
  `;
  const policy = options?.policy;
  const opened = rows.map(row => ({ row, operation: openPendingOperation(organizationId, row.id, row.operation) }));
  const accounts = await pendingAccounts(organizationId, opened.flatMap(({ row, operation }): Array<{ provider: string; accountId: string }> => row.preview.items ?? (Object.hasOwn(PROVIDER_LABELS, row.provider) ? [operation] : [])));
  return opened.map(({ row, operation }) => {
    return {
      ...row, accounts,
      // The same fields that the assistant's own approval card shows.
      preview: row.preview.items || !Object.hasOwn(PROVIDER_LABELS, row.provider) ? row.preview : { ...row.preview, review: reviewWrite(operation, row.preview) },
      operation: { tool: operation.tool, accountId: operation.accountId, kind: operation.kind },
      ...(policy && approvableInDashboard(operation)
        ? { dashboardApproval: row.operationHash === hashOperation(operation, policy) ? 'ready' : 'stale' }
        : {}),
    };
  });
}

export async function countPendingOperations(organizationId: string): Promise<number> {
  const rows = await db()<Array<{ count: number }>>`
    select count(*)::int as count from public.pending_operations
    where organization_id = ${organizationId} and consumed_at is null and expires_at > now()
  `;
  return rows[0]?.count ?? 0;
}

export async function countAuditEvents(organizationId: string): Promise<number> {
  const rows = await db()<Array<{ count: number }>>`
    select count(*)::int as count from public.audit_events where organization_id = ${organizationId}
  `;
  return rows[0]?.count ?? 0;
}
