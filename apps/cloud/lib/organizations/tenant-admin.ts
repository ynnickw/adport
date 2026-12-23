import 'server-only';
import type { Policy } from '@adport/core';
import type postgres from 'postgres';
import { db } from '@/lib/db';
import { safeProfileAvatarUrl } from '@/lib/organizations/member-profiles';
import type { TenantPrincipal } from '../types';
import { getOrganizationEntitlement, recommendedUpgradePlan } from '../billing/plans';
import { PlanLimitError } from '../billing/plan-limit';
import { capturePlanLimitReached } from '../product-analytics/plan-limit-analytics';
import { revokeKeysWithoutAdmin } from './api-key-access';
import { lockProjectOrganization } from './member-capacity';
import { requireProjectAdminAccess, resolveMembership } from '../repository';

export type AssignableRole = 'admin' | 'member' | 'viewer';

function requireMemberAdmin(principal: TenantPrincipal): void {
  if (!['owner', 'admin'].includes(principal.role ?? '')) throw new Error('Owner or admin access is required.');
}

function requireAssignableRole(principal: TenantPrincipal, role: AssignableRole): void {
  requireMemberAdmin(principal);
  if (role === 'admin' && principal.role !== 'owner') throw new Error('Only an owner can grant admin access.');
}

async function requireProjectManagedMember(sql: postgres.TransactionSql, projectId: string, userId: string): Promise<void> {
  const inherited = await sql`select 1 from public.organization_group_memberships member
    join public.organizations project on project.organization_group_id = member.organization_group_id
    where project.id = ${projectId} and member.user_id = ${userId} and member.role in ('owner', 'admin')`;
  if (inherited.length) throw new Error('Manage organization owners and admins in Organization settings.');
}

export async function listOrganizationMembers(organizationId: string) {
  const members = await db()<Array<{ userId: string; email: string; displayName: string; avatarUrl: string | null; role: string; createdAt: Date; inheritedFromOrganization: boolean }>>`
    select directory.*, private.profile_avatar_url(directory.user_id) as avatar_url,
      coalesce(member.role in ('owner', 'admin'), false) as inherited_from_organization
    from private.organization_member_directory(${organizationId}) directory
    join public.organizations project on project.id = ${organizationId}
    left join public.organization_group_memberships member
      on member.organization_group_id = project.organization_group_id and member.user_id = directory.user_id
  `;
  return members.map(member => ({ ...member, avatarUrl: safeProfileAvatarUrl(member.avatarUrl) }));
}

export async function changeOrganizationMemberRole(
  principal: TenantPrincipal,
  targetUserId: string,
  role: AssignableRole,
): Promise<void> {
  requireAssignableRole(principal, role);
  await db().begin(async (sql) => {
    const organizationId = await lockProjectOrganization(principal.organizationId, sql);
    const { role: actorRole } = await resolveMembership(principal.userId!, principal.organizationId, sql);
    requireAssignableRole({ ...principal, role: actorRole }, role);
    await requireProjectManagedMember(sql, principal.organizationId, targetUserId);
    const rows = await sql<Array<{ role: string }>>`
      select role from public.organization_memberships
      where organization_id = ${principal.organizationId} and user_id = ${targetUserId}
      for update
    `;
    const target = rows[0];
    if (!target) throw new Error('Member not found.');
    if (actorRole === 'admin' && ['owner', 'admin'].includes(target.role)) throw new Error('Admins cannot change owners or other admins.');
    if (target.role === 'owner') {
      const owners = await sql<Array<{ count: number }>>`
        select count(*)::int as count from public.organization_memberships
        where organization_id = ${principal.organizationId} and role = 'owner'
      `;
      if ((owners[0]?.count ?? 0) <= 1) throw new Error('Transfer ownership before changing the last owner.');
    }
    await sql`
      update public.organization_memberships set role = ${role}
      where organization_id = ${principal.organizationId} and user_id = ${targetUserId}
    `;
    await sql`
      insert into public.audit_events
        (organization_id, actor_user_id, event, provider, tool, account_id, summary)
      values (${principal.organizationId}, ${principal.userId ?? null}, 'member_role_updated', 'cloud',
        'member_role_update', ${targetUserId}, ${`Changed member role to ${role}`})
    `;
    await revokeKeysWithoutAdmin(sql, { organizationId, userId: targetUserId, actorUserId: principal.userId ?? null });
  });
}

export async function removeOrganizationMember(principal: TenantPrincipal, targetUserId: string): Promise<void> {
  requireMemberAdmin(principal);
  await db().begin(async (sql) => {
    const organizationId = await lockProjectOrganization(principal.organizationId, sql);
    const { role: actorRole } = await resolveMembership(principal.userId!, principal.organizationId, sql);
    requireMemberAdmin({ ...principal, role: actorRole });
    await requireProjectManagedMember(sql, principal.organizationId, targetUserId);
    const rows = await sql<Array<{ role: string }>>`
      select role from public.organization_memberships
      where organization_id = ${principal.organizationId} and user_id = ${targetUserId}
      for update
    `;
    const target = rows[0];
    if (!target) throw new Error('Member not found.');
    if (actorRole === 'admin' && ['owner', 'admin'].includes(target.role)) throw new Error('Admins cannot remove owners or other admins.');
    if (target.role === 'owner') {
      const owners = await sql<Array<{ count: number }>>`
        select count(*)::int as count from public.organization_memberships
        where organization_id = ${principal.organizationId} and role = 'owner'
      `;
      if ((owners[0]?.count ?? 0) <= 1) throw new Error('The last owner cannot be removed.');
    }
    await sql`
      delete from public.organization_memberships
      where organization_id = ${principal.organizationId} and user_id = ${targetUserId}
    `;
    await sql`update private.mcp_oauth_access_tokens set revoked_at = coalesce(revoked_at, now())
      where organization_id = ${principal.organizationId} and user_id = ${targetUserId} and organization_group_id is null`;
    await sql`update private.mcp_oauth_refresh_tokens set revoked_at = coalesce(revoked_at, now())
      where organization_id = ${principal.organizationId} and user_id = ${targetUserId} and organization_group_id is null`;
    await sql`update private.mcp_oauth_authorization_codes set consumed_at = coalesce(consumed_at, now())
      where organization_id = ${principal.organizationId} and user_id = ${targetUserId} and organization_group_id is null`;
    await sql`
      insert into public.audit_events
        (organization_id, actor_user_id, event, provider, tool, account_id, summary)
      values (${principal.organizationId}, ${principal.userId ?? null}, 'member_removed', 'cloud',
        'member_remove', ${targetUserId}, 'Removed organization member')
    `;
    await revokeKeysWithoutAdmin(sql, { organizationId, userId: targetUserId, actorUserId: principal.userId ?? null });
  });
}

export async function renameOrganization(principal: TenantPrincipal, name: string): Promise<void> {
  requireMemberAdmin(principal);
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 120) throw new Error('Organization name must be between 1 and 120 characters.');
  await db().begin(async (sql) => {
    await sql`
      update public.organizations
      set name = ${trimmed}, updated_at = now()
      where id = ${principal.organizationId}
    `;
    await sql`
      insert into public.audit_events
        (organization_id, actor_user_id, event, provider, tool, account_id, summary)
      values (${principal.organizationId}, ${principal.userId ?? null}, 'settings_updated', 'cloud',
        'organization_rename', '*', ${`Renamed organization to ${trimmed}`})
    `;
  });
}

export async function updateOrganizationSettings(
  principal: TenantPrincipal,
  policy: Policy,
  dataRetentionDays: number,
): Promise<void> {
  requireMemberAdmin(principal);
  await db().begin(async (sql) => {
    await lockProjectOrganization(principal.organizationId, sql);
    await requireProjectAdminAccess(principal.userId, principal.organizationId, sql);
    const entitlement = await getOrganizationEntitlement(principal.organizationId, sql);
    if (dataRetentionDays > entitlement.plan.maxRetentionDays) {
      const error = new PlanLimitError({
        kind: 'retention', currentPlan: entitlement.plan.name,
        recommendedPlan: recommendedUpgradePlan(entitlement.plan.id, { retentionDays: dataRetentionDays }),
        message: `${entitlement.plan.name} supports up to ${entitlement.plan.maxRetentionDays} days of retention. Upgrade for a longer audit history.`,
      });
      capturePlanLimitReached(principal, error.details, 'dashboard');
      throw error;
    }
    await sql`
      update public.organization_settings
      set policy = jsonb_strip_nulls(jsonb_build_object('require_dashboard_approval', policy->'require_dashboard_approval',
          'dashboard_approvers', policy->'dashboard_approvers'))
        || ${sql.json(policy as never)}, data_retention_days = ${dataRetentionDays}
      where organization_id = ${principal.organizationId}
    `;
    await sql`
      insert into public.audit_events
        (organization_id, actor_user_id, event, provider, tool, account_id, summary, details)
      values (${principal.organizationId}, ${principal.userId ?? null}, 'settings_updated', 'cloud',
        'organization_settings_update', '*', 'Updated organization safety policy and retention',
        ${sql.json({ dataRetentionDays, require_dashboard_approval: policy.require_dashboard_approval,
          dashboard_approvers: policy.dashboard_approvers } as never)})
    `;
  });
}
