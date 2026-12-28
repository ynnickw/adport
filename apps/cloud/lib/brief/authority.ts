import 'server-only';
import type postgres from 'postgres';
import { z } from 'zod';
import { canonicalAccountId, AdportError, approvesInDashboard, CAMPAIGN_PROVIDERS, type BriefView, type Policy, type ToolSelection, type WriteOperation } from '@adport/core';
import { db } from '../db';
import { providerAllowedForOrganization } from '../connections/provider-rollout';
import { catalogConnectionKey, loadToolSelection } from '../assistants/tool-catalog';
import { canWriteOnPlan, getOrganizationEntitlement } from '../billing/plans';
import { lockProjectOrganization } from '../organizations/member-capacity';
import { availableAccounts, requireAccount, type PlatformScope } from '../monitoring/store';
import { listOrganizationAdAccounts, recordAudit, resolveMembership } from '../repository';
import type { TenantPrincipal } from '../types';

type Sql = postgres.Sql | postgres.TransactionSql;
const version = z.number().int().nonnegative();
const id = z.string().trim().min(1).max(200);
export const authorityInput = z.union([
  z.strictObject({ mode: z.enum(['standard', 'read', 'preview']), revision: version }),
  z.strictObject({ mode: z.literal('pause'), revision: version, provider: z.enum(CAMPAIGN_PROVIDERS),
    accountId: id, campaignId: id, attemptLimit: z.number().int().min(1).max(10), expiresAt: z.iso.datetime() }),
]);
type Authority = z.infer<typeof authorityInput>;
type Row = { mode: Authority['mode']; revision: number; provider: string | null; accountId: string | null;
  campaignId: string | null; attemptLimit: number | null; expiresAt: Date | null; used: number; expired: boolean };
const denied = (message: string) => new AdportError('POLICY_VIOLATION', message);
const manual = 'A person must review and apply this preview in the Adport dashboard.';
const internal = (op: WriteOperation) => ['brief', 'monitoring', 'media'].includes(op.provider)
  || ['tiktok_set_catalog_access', 'reddit_set_catalog_access'].includes(op.tool);

export async function authority(projectId: string, sql: Sql = db()) {
  const [row] = await sql<Row[]>`
    select mode, revision, provider, account_id, campaign_id, attempt_limit, expires_at,
      expires_at <= clock_timestamp() as expired,
      (select count(*)::int from private.brief_attempts where organization_id = ${projectId}
        and claimed_at > clock_timestamp() - interval '24 hours') as used
    from private.brief_authority where organization_id = ${projectId}`;
  return row;
}

export function canTargetCampaigns(selection?: ToolSelection) {
  return selection?.profile !== 'reporting' && !(selection?.profile === 'full' && selection.categories?.length && !selection.categories.includes('campaigns'));
}

export function protectedAccount(policy: Policy, provider: string, account: string) {
  return policy.protected_accounts?.some(value => canonicalAccountId(provider, value) === canonicalAccountId(provider, account));
}

// Use the same cross-project billing rank as the real provider runtime.
// Only enabled accounts from a currently usable connection can qualify.
export async function pauseAccounts(project: string, sql: Sql = db()) {
  const [enabled, inventory, gravityReader] = await Promise.all([
    availableAccounts(project, sql), listOrganizationAdAccounts(project, sql),
    sql`select 1 from public.connections where organization_id = ${project} and provider = 'gravity'
        and 'read' = any(scopes) and not ('write' = any(scopes))`,
  ]);
  return enabled.filter(account => CAMPAIGN_PROVIDERS.some(id => id === account.provider && providerAllowedForOrganization(id, project))
    && !(account.provider === 'gravity' && gravityReader.length)
    && inventory.some(item => item.provider === account.provider && item.accountId === account.accountId && item.enabled && !item.reportingOnly));
}

export async function visibleAuthority(project: string, row: Row | undefined, scope: PlatformScope, write: boolean, policy: Policy): Promise<NonNullable<BriefView['authority']>> {
  const revision = row?.revision ?? 0;
  if (!write || row?.mode === 'read') return { access: 'read', revision };
  if (approvesInDashboard(policy)) return { access: 'preview', revision };
  if (!row || row.mode === 'standard') return { access: 'standard', revision };
  if (row.mode !== 'pause' || row.expired || (scope && !scope.includes(row.provider!))
    || protectedAccount(policy, row.provider!, row.accountId!)
    || !(await pauseAccounts(project)).some(account => account.provider === row.provider && account.accountId === row.accountId)) return { access: 'preview', revision };
  return { access: 'pause', revision, provider: row.provider!, account_id: row.accountId!, campaign_id: row.campaignId!,
    limit_24h: row.attemptLimit!, remaining_24h: Math.max(0, row.attemptLimit! - row.used), expires_at: row.expiresAt!.toISOString() };
}

export async function setAuthority(principal: TenantPrincipal, input: Authority) {
  const { organizationId: projectId, userId } = principal;
  if (!userId || principal.apiKeyId || principal.oauthTokenId || !principal.scopes.includes('tools:write')) throw denied('Sign in as the project owner.');
  return db().begin(async sql => {
    await lockProjectOrganization(projectId, sql);
    if ((await resolveMembership(userId, projectId, sql)).role !== 'owner') throw denied('Only the owner may change assistant authority.');
    const current = await authority(projectId, sql);
    if ((current?.revision ?? 0) !== input.revision) throw new AdportError('PENDING_MISMATCH', 'Assistant authority changed. Refresh before saving.');
    const pause = input.mode === 'pause' ? input : undefined;
    if (pause) {
      const account = requireAccount(await pauseAccounts(projectId, sql), pause.provider, pause.accountId, null);
      if (account.accountId !== pause.accountId) throw denied('Use the exact account ID.');
      const [valid] = await sql`select 1 where ${pause.expiresAt}::timestamptz > clock_timestamp()
        and ${pause.expiresAt}::timestamptz <= clock_timestamp() + interval '30 days'`;
      if (!valid) throw denied('Choose a future expiry within 30 days.');
      const [settings] = await sql<Array<{ policy: Policy }>>`select policy from public.organization_settings where organization_id = ${projectId} for share`;
      if (settings && protectedAccount(settings.policy, pause.provider, pause.accountId)) throw denied('This account is protected by project policy.');
      if (settings && approvesInDashboard(settings.policy)) throw denied('Your project requires dashboard approvals.');
    }
    await sql`insert into private.brief_authority (organization_id, revision, mode, provider, account_id, campaign_id, attempt_limit, expires_at)
      values (${projectId}, ${input.revision + 1}, ${input.mode}, ${pause?.provider ?? null}, ${pause?.accountId ?? null},
        ${pause?.campaignId ?? null}, ${pause?.attemptLimit ?? null}, ${pause?.expiresAt ?? null})
      on conflict (organization_id) do update set revision = excluded.revision, mode = excluded.mode,
        provider = excluded.provider, account_id = excluded.account_id, campaign_id = excluded.campaign_id,
        attempt_limit = excluded.attempt_limit, expires_at = excluded.expires_at, changed_at = clock_timestamp()`;
    await recordAudit(principal, { event: 'settings_updated', provider: 'brief', tool: 'assistant_authority', accountId: projectId,
      summary: 'Changed assistant authority to ' + input.mode, details: { ...input, revision: input.revision + 1 } }, sql);
  });
}

/** Only the normalized tool has an exact single-target contract. Native tools,
 * recommendations with a different payload and change sets take the manual path. */
function matches(row: Row, op: WriteOperation) {
  return row.mode === 'pause' && !row.expired && row.used < row.attemptLimit!
    && op.kind === 'update' && op.tool === 'campaign_set_status' && !op.affectedAccountIds?.length
    && op.provider === row.provider && op.accountId === row.accountId && op.payload.provider === row.provider
    && op.payload.campaign_id === row.campaignId && op.payload.status === 'paused' && Object.keys(op.payload).length === 3;
}

export async function authorityRoute(principal: TenantPrincipal, op: WriteOperation) {
  if (internal(op)) return { revision: 0 };
  const row = await authority(principal.organizationId);
  if (row?.mode === 'read') throw denied('This project only allows assistants to read and recommend ad changes.');
  if (!row || row.mode === 'standard') return { revision: row?.revision ?? 0 };
  return { revision: row.revision, route: matches(row, op) && principal.scopes.includes('tools:write') && (principal.apiKeyId || principal.oauthTokenId)
    ? 'delegated' as const : 'dashboard' as const };
}

async function verifyWriter(sql: postgres.TransactionSql, principal: TenantPrincipal, provider: string) {
  const { organizationId: project, userId, apiKeyId, oauthTokenId, clientId } = principal;
  if (!principal.scopes.includes('tools:write') || (!apiKeyId && !oauthTokenId)) throw denied(manual);
  const [credential] = apiKeyId ? await sql`select 1 from public.api_keys where organization_id = ${project} and id = ${apiKeyId}
    and exists (select 1 from public.organizations where id = ${project} and archived_at is null)
    and revoked_at is null and (expires_at is null or expires_at > clock_timestamp()) and 'tools:write' = any(scopes) for share`
    : await sql`select 1 from private.mcp_oauth_access_tokens t join public.organizations p on p.id = ${project}
      where t.token_id = ${oauthTokenId ?? null} and t.client_id = ${clientId ?? null} and t.user_id = ${userId ?? null}
        and p.archived_at is null and t.revoked_at is null and t.expires_at > clock_timestamp() and 'tools:write' = any(t.scopes)
        and t.organization_group_id is not distinct from ${principal.oauthOrganizationGroupId ?? null}::uuid
        and t.organization_grant_id is not distinct from ${principal.oauthOrganizationGrantId ?? null}::uuid
        and ((t.organization_group_id is null and t.organization_grant_id is null and t.organization_id = p.id) or t.organization_group_id = p.organization_group_id
          or exists (select 1 from private.mcp_oauth_organization_grants g where g.id = t.organization_grant_id
            and g.user_id = t.user_id and g.client_id = t.client_id and g.resource = t.resource and p.organization_group_id = any(g.organization_group_ids))) for share of t`;
  if (!credential) throw denied('Assistant access expired or was revoked.');
  const role = userId ? (await resolveMembership(userId, project, sql)).role : undefined;
  const selection = await loadToolSelection(principal, sql);
  if (!canTargetCampaigns(selection) || (selection.providers && !selection.providers.some(item => item === provider))
    || !await canWriteOnPlan((await getOrganizationEntitlement(project, sql)).plan, project, userId, role, sql)) throw denied(manual);
}

/** After acquiring the project lock, read a fresh counter in a new statement.
 * Claim and single-use consumption commit together, before provider execution. */
export async function claimAuthority(sql: postgres.TransactionSql, principal: TenantPrincipal, op: WriteOperation,
  pending: { delegated: boolean; authorityRevision: number }, pendingId: string, policy: Policy) {
  if (internal(op)) return;
  const project = principal.organizationId;
  const row = await authority(project, sql);
  if ((row?.revision ?? 0) !== pending.authorityRevision) throw denied('Assistant authority changed. Request a fresh preview or approve in the dashboard.');
  if (!row || row.mode === 'standard') return;
  if (!pending.delegated || approvesInDashboard(policy) || !matches(row, op)) throw denied(manual);
  await verifyWriter(sql, principal, op.provider);
  requireAccount(await pauseAccounts(project, sql), op.provider, op.accountId, null);
  const claimed = await sql`insert into private.brief_attempts (organization_id, pending_id, revision)
    select ${project}, ${pendingId}, ${row.revision} where clock_timestamp() < ${row.expiresAt}`;
  if (!claimed.count) throw denied(manual);
  await recordAudit(principal, { event: 'note', provider: op.provider, tool: op.tool, accountId: op.accountId, pendingId,
    summary: 'Claimed a delegated campaign pause', details: {
      connection: principal.oauthOrganizationGrantId ? 'grant:' + principal.oauthOrganizationGrantId : catalogConnectionKey(principal),
      authority_revision: row.revision, campaign_id: row.campaignId, attempts_24h: row.used + 1,
    } }, sql);
}
