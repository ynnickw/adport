import 'server-only';
import type { Account } from '@adport/core';
import type postgres from 'postgres';
import { db } from '@/lib/db';
import { HttpError } from '@/lib/http';
import { decryptSecret, encryptSecret } from '@/lib/crypto';
import { safeReturnPath } from '@/lib/auth/return-path';
import { credentialSubjectDigest, type CloudProvider, type StoredMetaCredential, type StoredProviderCredential, type TenantPrincipal } from '../types';
import { providerLabel, usesAdAccountSlot } from './providers';
import { PlanLimitError, recommendUpgradePlan } from '../billing/plan-limit';
import { capturePlanLimitReached } from '../product-analytics/plan-limit-analytics';
import type { PlanId } from '../billing/plans';
import { lockProjectOrganization } from '../organizations/member-capacity';
import { recordAudit, requireProjectAdminAccess } from '../repository';

interface SelectionRow {
  id: string;
  connectionId: string;
  provider: CloudProvider;
  ciphertext: string;
  returnPath: string;
}

function requireManager(principal: TenantPrincipal) {
  if (!principal.userId || !['owner', 'admin'].includes(principal.role ?? '')) {
    throw new HttpError('Owner or admin access is required.', 403);
  }
}

export const selectionAad = (organizationId: string, id: string) => `account-selection:${organizationId}:${id}`;

interface SelectablePage { id: string; name: string; category?: string }
interface StagedGrant { credential: StoredProviderCredential; scopes: string[]; replacesInventory?: boolean }
interface SelectionDraft { accountIds: string[]; pageIds: string[] }
interface Discovery { draft?: SelectionDraft; initialPageIds?: string[]; accounts: Account[]; pages?: SelectablePage[]; grant: StagedGrant }
function discovery(ciphertext: string, organizationId: string, id: string): Discovery {
  return decryptSecret<Discovery>(ciphertext, selectionAad(organizationId, id));
}

type Sql = postgres.Sql | postgres.TransactionSql;
interface ConnectionRevision { id: string; version: string; usable: boolean }

export async function getConnectionRevision(organizationId: string, provider: CloudProvider, sql: Sql = db(), lock = false): Promise<ConnectionRevision | undefined> {
  const [connection] = await sql<ConnectionRevision[]>`
    select connection.id,
      json_build_array(connection.status, connection.connected_at, connection.account_selection_id, selection.id)::text as version,
      connection.status = 'connected' and connection.account_selection_id is null
        and exists (select 1 from private.provider_credentials where connection_id = connection.id) as usable
    from public.connections connection
    left join private.provider_account_selections selection on selection.connection_id = connection.id
    where connection.organization_id = ${organizationId} and connection.provider = ${provider}
    ${lock ? sql`for update of connection` : sql``}
  `;
  return connection;
}

/** Account IDs are local to a Matomo instance or a PostHog Cloud region. Another origin needs a fresh selection. */
function credentialOrigin(credential: StoredProviderCredential) {
  return 'url' in credential ? credential.url : 'region' in credential ? credential.region : undefined;
}

/** Verified grants and discovery stay encrypted together until selection is committed. */
export async function stageAccountSelection(input: {
  principal: TenantPrincipal;
  id: string;
  provider: CloudProvider;
  accounts: Account[];
  pages?: SelectablePage[];
  returnPath: string;
  grant: StagedGrant;
  previous: ConnectionRevision | undefined;
}): Promise<void> {
  requireManager(input.principal);
  const { organizationId, userId } = input.principal;
  const accounts = [...new Map(input.accounts.map(account => [account.id, {
    provider: input.provider, id: account.id, name: account.name || account.id,
    currency: account.currency, status: account.status,
  }])).values()];
  await db().begin(async sql => {
    await lockProjectOrganization(organizationId, sql);
    await requireProjectAdminAccess(userId, organizationId, sql);
    const current = await getConnectionRevision(organizationId, input.provider, sql, true);
    if (current?.id !== input.previous?.id || current?.version !== input.previous?.version) {
      throw new HttpError('This connection changed during authorization. Re-authorize to choose accounts.', 409);
    }
    const connectionId = current?.id ?? (await sql<Array<{ id: string }>>`
      insert into public.connections (organization_id, provider, status, connected_by, account_selection_id)
      values (${organizationId}, ${input.provider}, 'connected', ${userId!}, ${input.id}) returning id
    `)[0]!.id;
    if (current && !current.usable) {
      await sql`update public.connections set status = 'connected', account_selection_id = ${input.id},
        last_error = null, revoked_at = null where id = ${connectionId}`;
    }
    let grant = input.grant;
    if (current && ['matomo', 'posthog'].includes(input.provider)) {
      const [previous] = await sql<Array<{ ciphertext: string }>>`
        select ciphertext from private.provider_credentials where connection_id = ${connectionId} for update
      `;
      if (previous && credentialOrigin(decryptSecret(previous.ciphertext, `connection:${organizationId}:${input.provider}`)) !== credentialOrigin(grant.credential)) {
        grant = { ...grant, replacesInventory: true };
      }
    }
    await sql`delete from private.provider_account_selections where connection_id = ${connectionId}`;
    let initialPageIds: string[] = [];
    if (input.provider === 'meta') {
      const [previous] = await sql<Array<{ ciphertext: string }>>`
        select ciphertext from private.provider_credentials where connection_id = ${connectionId}
          and organization_id = ${organizationId} and provider = 'meta'
      `;
      if (previous) initialPageIds = decryptSecret<StoredMetaCredential>(previous.ciphertext,
        `connection:${organizationId}:meta`).selectedPageIds ?? [];
    }
    await sql`
      insert into private.provider_account_selections
        (id, organization_id, connection_id, provider, user_id, ciphertext, return_path, subject_digest)
      values (${input.id}, ${organizationId}, ${connectionId}, ${input.provider},
        ${userId!}, ${encryptSecret({ accounts, grant, ...(input.provider === 'meta' ? {
          initialPageIds, pages: [...new Map((input.pages ?? []).map(page => [page.id, { id: page.id, name: page.name, category: page.category }])).values()],
        } : {}) }, selectionAad(organizationId, input.id))},
        ${safeReturnPath(input.returnPath)}, ${credentialSubjectDigest(input.provider, grant.credential)})
    `;
  });
}

function selectionRows(sql: Sql, principal: TenantPrincipal, id: string, lock = false) {
  return sql<SelectionRow[]>`
    select selection.id, selection.connection_id, selection.provider, selection.ciphertext, selection.return_path
    from private.provider_account_selections selection
    join public.connections connection on connection.id = selection.connection_id
      and (connection.account_selection_id = selection.id or connection.account_selection_id is null)
    where selection.id = ${id} and selection.organization_id = ${principal.organizationId}
      and selection.user_id = ${principal.userId!} and selection.expires_at > now()
      and connection.status = 'connected'
    ${lock ? sql`for update of connection, selection` : sql``}
  `;
}

export async function getAccountSelection(principal: TenantPrincipal, id: string) {
  requireManager(principal);
  const rows = await selectionRows(db(), principal, id);
  const row = rows[0];
  if (!row) return undefined;
  const { accounts, pages, grant, draft, initialPageIds } = discovery(row.ciphertext, principal.organizationId, id);
  return { id: row.id, provider: row.provider, returnPath: safeReturnPath(row.returnPath), accounts, pages,
    initialPageIds, draft, replacesInventory: grant.replacesInventory };
}

/** Remember intent only. Never extend a provider grant or activate access during billing. */
export async function rememberSelection(principal: TenantPrincipal, id: string, draft: SelectionDraft) {
  requireManager(principal);
  await db().begin(async sql => {
    await requireProjectAdminAccess(principal.userId, principal.organizationId, sql);
    const [row] = await sql<Array<{ ciphertext: string }>>`
      select ciphertext from private.provider_account_selections where id = ${id}
        and organization_id = ${principal.organizationId} and user_id = ${principal.userId!}
        and expires_at > now() for update
    `;
    if (!row) throw new HttpError('Selection expired. Reconnect to choose accounts again.', 409);
    const snapshot = discovery(row.ciphertext, principal.organizationId, id);
    const accounts = new Set(snapshot.accounts.map(a => a.id));
    const pages = new Set(snapshot.pages?.map(p => p.id));
    if (draft.accountIds.some(value => !accounts.has(value)) || draft.pageIds.some(value => !pages.has(value))) {
      throw new HttpError('Selection changed. Refresh and try again.', 409);
    }
    await sql`update private.provider_account_selections set ciphertext =
      ${encryptSecret({ ...snapshot, draft }, selectionAad(principal.organizationId, id))} where id = ${id}`;
  });
}

/** Commit a subset atomically, then destroy the full discovery snapshot. */
export async function saveAccountSelection(principal: TenantPrincipal, id: string, accountIds: string[], pageIds?: string[], activation?: {
  maxActiveAccounts: number | null; currentPlan: string; currentPlanId: PlanId;
}) {
  requireManager(principal);
  return db().begin(async sql => {
    // Serialize inventory changes with account activation and other selections.
    await lockProjectOrganization(principal.organizationId, sql);
    await requireProjectAdminAccess(principal.userId, principal.organizationId, sql);
    await sql`select id from public.organizations where id = ${principal.organizationId} for update`;
    const rows = await selectionRows(sql, principal, id, true);
    const row = rows[0];
    if (!row) throw new HttpError('This account selection has expired or was already saved. Re-authorize to choose accounts again.', 409);
    const { accounts, pages, grant } = discovery(row.ciphertext, principal.organizationId, id);
    if (row.provider === 'meta' && pages !== undefined && pageIds === undefined) {
      throw new HttpError('Choose Facebook Pages before saving. Refresh this selection and try again.', 400);
    }
    const selectedPageIds = pageIds ?? [];
    if (new Set(selectedPageIds).size !== selectedPageIds.length ||
      selectedPageIds.some(value => row.provider !== 'meta' || !pages?.some(page => page.id === value))) {
      throw new HttpError('Only Pages returned by this authorization may be added.', 400);
    }
    const selectedIds = new Set(accountIds);
    if (selectedIds.size !== accountIds.length || accountIds.some(value => !accounts.some(account => account.id === value))) {
      throw new HttpError('Only accounts returned by this authorization may be added.', 400);
    }
    const selected = accounts.filter(account => selectedIds.has(account.id));
    // Existing disabled rows stay disabled even when adding more accounts.
    const existing = grant.replacesInventory ? [] : await sql<Array<{ accountId: string }>>`
      select account_id from public.organization_ad_accounts
      where organization_id = ${principal.organizationId} and provider = ${row.provider} for update
    `;
    const previous = new Set(existing.map(account => account.accountId));
    const newIds = accountIds.filter(value => !previous.has(value));
    const enable = Boolean(activation && newIds.length);
    const credential = row.provider === 'meta' ? { ...grant.credential, selectedPageIds } : grant.credential;
    await sql`insert into private.provider_credentials (connection_id, organization_id, provider, ciphertext, subject_digest)
      values (${row.connectionId}, ${principal.organizationId}, ${row.provider},
        ${encryptSecret(credential, `connection:${principal.organizationId}:${row.provider}`)}, ${credentialSubjectDigest(row.provider, credential)})
      on conflict (connection_id) do update set ciphertext = excluded.ciphertext, subject_digest = excluded.subject_digest,
        key_version = 1, updated_at = now()`;
    await sql`update public.connections set scopes = ${grant.scopes}, connected_by = ${principal.userId!},
      connected_at = clock_timestamp(), last_verified_at = now() where id = ${row.connectionId}`;
    await sql`
      delete from public.organization_ad_accounts where organization_id = ${principal.organizationId}
        and provider = ${row.provider} and (${grant.replacesInventory ?? false} or not (account_id = any(${accountIds}::text[])))
    `;
    for (const account of selected) {
      await sql`
        insert into public.organization_ad_accounts
          (organization_id, connection_id, provider, account_id, name, currency, status)
        values (${principal.organizationId}, ${row.connectionId}, ${row.provider}, ${account.id},
          ${account.name}, ${account.currency ?? null}, ${account.status ?? null})
        on conflict (organization_id, provider, account_id) do update set
          connection_id = excluded.connection_id, name = excluded.name, currency = excluded.currency,
          status = excluded.status, last_seen_at = now()
      `;
    }
    if (activation && newIds.length) {
      if (usesAdAccountSlot(row.provider)) {
        const [capacity] = await sql<Array<{ used: number; additional: number }>>`
          select count(*) filter (where account.enabled)::int as used,
            count(*) filter (where account.organization_id = ${principal.organizationId}
              and account.provider = ${row.provider} and not account.enabled
              and account.account_id = any(${newIds}::text[]))::int as additional
          from public.organization_ad_accounts account
          join public.organizations project on project.id = account.organization_id
          where project.organization_group_id = (select organization_group_id from public.organizations where id = ${principal.organizationId})
            and project.archived_at is null and private.provider_uses_ad_account_slot(account.provider)
        `;
        if (!capacity) throw new HttpError('Could not check account capacity. Try again.', 503);
        if (activation.maxActiveAccounts !== null && capacity.used + capacity.additional > activation.maxActiveAccounts) {
          const error = new PlanLimitError({ kind: 'active_accounts', currentPlan: activation.currentPlan, recommendedPlan: recommendUpgradePlan(activation.currentPlanId, { activeAccounts: capacity.used + capacity.additional }),
            message: `Your plan allows ${activation.maxActiveAccounts} enabled accounts across projects. Choose fewer accounts, disable another account, or import without enabling.` });
          capturePlanLimitReached(principal, error.details, 'dashboard');
          throw error;
        }
      }
      await sql`update public.organization_ad_accounts set enabled = true
        where organization_id = ${principal.organizationId} and provider = ${row.provider} and account_id = any(${newIds}::text[])`;
    }
    await sql`
      update public.connections set account_selection_id = null, external_subject = null,
        external_label = ${`${selected.length} added ${providerLabel(row.provider)} account(s)`}
      where id = ${row.connectionId} and organization_id = ${principal.organizationId}
    `;
    await sql`delete from private.provider_account_selections where id = ${id} and organization_id = ${principal.organizationId}`;
    await recordAudit(principal, {
      event: 'account_access_updated', provider: row.provider, tool: 'account_selection_save', accountId: '*',
      summary: `Added ${selected.length} selected ${providerLabel(row.provider)} account(s)`,
      details: { selectedAccountIds: accountIds, enabledAccountIds: enable ? newIds : [], ...(row.provider === 'meta' ? { selectedPageIds } : {}) },
    }, sql);
    return { returnPath: safeReturnPath(row.returnPath), count: selected.length, provider: row.provider, enabledCount: enable ? newIds.length : 0 };
  });
}
