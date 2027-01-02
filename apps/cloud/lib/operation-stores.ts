import 'server-only';
import { selectionTargets } from './runtime/selection-targets';
import type postgres from 'postgres';
import { accountKey } from './connections/account-scope';
import { PROVIDER_LABELS } from './connections/providers';
import type { ApprovalState, ApprovalStatus, AuditEntry, AuditFinding, FindingStatus, FindingsRepository, PendingOperation, Policy } from '@adport/core';
import { AdportError, approvableInDashboard, hashOperation, policySchema, replacesPreview, requiresDashboardApproval, reviewWrite } from '@adport/core';
import { authorityRoute, claimAuthority } from './brief/authority';
import { ADMIN_APPROVAL_NOTE, mayApprove } from '@/lib/brief/access';
import { db } from '@/lib/db';
import { openPendingOperation, sealPendingOperation } from './runtime/pending-operation';
import { lockProjectOrganization } from './organizations/member-capacity';
import { type TenantPrincipal } from './types';

export async function recordAudit(
  principal: TenantPrincipal,
  entry: {
    event: AuditEntry['event'] | 'connected' | 'revoked' | 'api_key_created' | 'api_key_revoked'
      | 'member_invited' | 'member_role_updated' | 'member_removed' | 'settings_updated'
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

export class PostgresPendingStore {
  constructor(private readonly principal: TenantPrincipal, private readonly dashboardOperationId?: string) {}

  async put(operation: PendingOperation) {
    const { revision, route } = await authorityRoute(this.principal, operation.op);
    const insert = (sql: postgres.Sql | postgres.TransactionSql) => sql`
      insert into public.pending_operations
        (id, organization_id, provider, operation_hash, operation, preview, created_by, created_at, expires_at, authority_revision, delegated)
      values
        (${operation.id}, ${this.principal.organizationId}, ${operation.provider}, ${operation.opHash},
         ${db().json(sealPendingOperation(this.principal.organizationId, operation.id, operation.op) as never)}, ${db().json(operation.preview as never)},
         ${this.principal.userId ?? null}, ${operation.createdAt}, ${operation.expiresAt}, ${revision}, ${route === 'delegated'})
    `;
    // A reconnect can repeat an identical note proposal. Reuse the same
    // still-open preview and original deadline. Never reuse an ad approval.
    if (operation.provider === 'brief' && operation.op.tool === 'brief_note_add') {
      return db().begin(async sql => {
        await lockProjectOrganization(this.principal.organizationId, sql);
        const [open] = await sql<Array<{ id: string; expiresAt: Date }>>`
          select id, expires_at from public.pending_operations
          where organization_id = ${this.principal.organizationId} and provider = 'brief'
            and created_by is not distinct from ${this.principal.userId ?? null}::uuid
            and operation_hash = ${operation.opHash} and expires_at > clock_timestamp() and consumed_at is null
          order by created_at desc limit 1 for update`;
        if (open) return { reusedId: open.id, expiresAt: open.expiresAt.toISOString() };
        await insert(sql);
        return undefined;
      });
    }
    await insert(db());
    return route;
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
    return db().begin(sql => this.consumeInTransaction(sql, id, expectedHash));
  }

  async consumeInTransaction(sql: postgres.TransactionSql, id: string, expectedHash: string): Promise<boolean> {
    if (this.dashboardOperationId !== id) await lockProjectOrganization(this.principal.organizationId, sql);
    // Serialize claims with changes to the project policy. A request already
    // revalidating at the provider must still honor a newly enabled rule.
    const [settings] = await sql<Array<{ policy: unknown }>>`
      select policy from public.organization_settings where organization_id = ${this.principal.organizationId} for share`;
    const [selected] = await sql<Array<{ operation: unknown; provider: string; authorityRevision: number; delegated: boolean }>>`select operation, provider, authority_revision, delegated from public.pending_operations
      where id = ${id} and organization_id = ${this.principal.organizationId}
        and operation_hash = ${expectedHash} and consumed_at is null for update`;
    if (!selected) return false;
    const policy = policySchema.parse(settings?.policy ?? {});
    const operation = openPendingOperation(this.principal.organizationId, id, selected.operation);
    const dashboard = this.dashboardOperationId === id;
    if (requiresDashboardApproval(policy, operation) && !dashboard) {
      throw new AdportError('POLICY_VIOLATION', 'Approve this change in the Adport dashboard.');
    }
    if (dashboard && !mayApprove(policy, operation.tool, this.principal.role)) {
      throw new AdportError('POLICY_VIOLATION', ADMIN_APPROVAL_NOTE);
    }
    if ((dashboard || selected.delegated) && hashOperation(operation, policy) !== expectedHash) throw new AdportError('PENDING_MISMATCH', 'The project policy changed. Request a fresh preview.');
    if (!dashboard) await claimAuthority(sql, this.principal, operation, selected, id, policy);
    // Check the deadline after acquiring the row lock, not before a wait.
    const rows = await sql`update public.pending_operations set consumed_at = clock_timestamp()
      where id = ${id} and organization_id = ${this.principal.organizationId}
        and operation_hash = ${expectedHash} and consumed_at is null and expires_at > clock_timestamp()
      returning id`;
    if (!rows.length && selected.delegated) throw new AdportError('PENDING_EXPIRED', 'The preview expired. Request a fresh preview.');
    return rows.length === 1;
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
    const sql = db();
    const rows = await sql<Array<{ finding: AuditFinding }>>`
      select finding from public.findings
      where organization_id = ${this.organizationId}
        ${filter.status ? sql`and status = ${filter.status}` : sql``}
        ${filter.provider ? sql`and provider = ${filter.provider}` : sql``}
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
  selectionKeys?: string[];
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
      ...row, accounts, selectionKeys: selectionTargets(operation, row.preview),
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
