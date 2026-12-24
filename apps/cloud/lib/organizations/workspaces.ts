import 'server-only';
import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import { db } from '@/lib/db';
import { HttpError } from '@/lib/http';
import { safeProfileAvatarUrl } from '@/lib/organizations/member-profiles';
import type { TenantPrincipal } from '../types';
import { revokeKeysWithoutAdmin } from './api-key-access';
import { lockProjectOrganization, requireEditingSeat } from './member-capacity';

export type OrganizationRole = NonNullable<TenantPrincipal['role']>;
export interface ProjectAccess {
  id: string;
  name: string;
  logoPath: string | null;
  organizationId: string;
  organizationName: string;
  organizationLogoPath: string | null;
  role: OrganizationRole;
  organizationRole: OrganizationRole;
  defaultProjectId: string;
  archivedAt: Date | null;
}

export async function listProjectAccess(userId: string): Promise<ProjectAccess[]> {
  return db()<ProjectAccess[]>`
    select project.id, project.name, project.logo_path, company.id as organization_id, company.name as organization_name, company.logo_path as organization_logo_path,
      access.role, member.role as organization_role, company.default_project_id, project.archived_at
    from private.project_memberships access
    join public.organizations project on project.id = access.organization_id
    join public.organization_groups company on company.id = project.organization_group_id
    join public.organization_group_memberships member on member.organization_group_id = company.id and member.user_id = access.user_id
    where access.user_id = ${userId}
    order by company.created_at, company.id, (project.id = company.default_project_id) desc, project.created_at, project.id
  `;
}

export async function requireOrganizationAdmin(userId: string, organizationId: string, sql: postgres.Sql | postgres.TransactionSql = db()) {
  const rows = await sql<Array<{ role: OrganizationRole; defaultProjectId: string; name: string }>>`
    select member.role, company.default_project_id, company.name
    from public.organization_groups company
    join public.organization_group_memberships member on member.organization_group_id = company.id
    where company.id = ${organizationId} and member.user_id = ${userId}
  `;
  const organization = rows[0];
  if (!organization || !['owner', 'admin'].includes(organization.role)) throw new HttpError('Organization owner or admin access is required.', 403);
  return organization;
}

function checkedName(name: string): string {
  const value = name.trim();
  if (!value || value.length > 120) throw new HttpError('Name must be between 1 and 120 characters.', 400);
  return value;
}

export async function createOrganization(userId: string, name: string): Promise<string> {
  const organizationName = checkedName(name);
  const id = randomUUID();
  await db().begin(async sql => {
    await sql`insert into public.organizations (id, name, slug, created_by)
      values (${id}, 'General', ${`org-${id}`}, ${userId})`;
    await sql`update public.organization_groups set name = ${organizationName} where id = ${id}`;
    await sql`insert into public.organization_memberships (organization_id, user_id, role) values (${id}, ${userId}, 'owner')`;
    await sql`insert into public.organization_settings (organization_id) values (${id})`;
    await sql`insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary)
      values (${id}, ${userId}, 'settings_updated', 'cloud', 'organization_create', '*', 'Created organization and default project')`;
  });
  return id;
}

export async function createProject(userId: string, organizationId: string, name: string): Promise<string> {
  const projectName = checkedName(name);
  const id = randomUUID();
  await db().begin(async sql => {
    await sql`select id from public.organization_groups where id = ${organizationId} for update`;
    await requireOrganizationAdmin(userId, organizationId, sql);
    await sql`insert into public.organizations (id, name, slug, created_by, organization_group_id)
      values (${id}, ${projectName}, ${`project-${id}`}, ${userId}, ${organizationId})`;
    await sql`insert into public.organization_settings (organization_id) values (${id})`;
    await sql`insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary)
      values (${id}, ${userId}, 'settings_updated', 'cloud', 'project_create', '*', 'Created isolated project')`;
  });
  return id;
}

export async function updateProject(userId: string, projectId: string, input: { name?: string; archived?: boolean }): Promise<void> {
  await db().begin(async sql => {
    const organizationId = await lockProjectOrganization(projectId, sql);
    await requireOrganizationAdmin(userId, organizationId, sql);
    if (input.name !== undefined) await sql`update public.organizations set name = ${checkedName(input.name)} where id = ${projectId}`;
    if (input.archived !== undefined) {
      await sql`update public.organizations set archived_at = ${input.archived ? new Date() : null} where id = ${projectId}`;
      if (input.archived) await sql`update public.organization_ad_accounts set enabled = false where organization_id = ${projectId}`;
    }
    await sql`insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary)
      values (${projectId}, ${userId}, 'settings_updated', 'cloud', 'project_update', '*',
        ${input.archived === true ? 'Archived project and suspended agent access' : input.archived === false ? 'Restored project' : 'Renamed project'})`;
  });
}

export async function changeDefaultProject({ actorUserId, organizationId, currentDefaultProjectId, newDefaultProjectId }: {
  actorUserId: string;
  organizationId: string;
  currentDefaultProjectId: string;
  newDefaultProjectId: string;
}): Promise<string> {
  return db().begin(async sql => {
    await sql`select id from public.organization_groups where id = ${organizationId} for update`;
    const organization = await requireOrganizationAdmin(actorUserId, organizationId, sql);
    if (organization.role !== 'owner') throw new HttpError('Only organization owners can change the default project.', 403);
    const alreadyDefault = organization.defaultProjectId === newDefaultProjectId;
    if (!alreadyDefault && organization.defaultProjectId !== currentDefaultProjectId) {
      throw new HttpError('The default project changed. Refresh Projects and try again.', 409);
    }
    const [project] = await sql<Array<{ name: string }>>`
      select name from public.organizations where id = ${newDefaultProjectId}
        and organization_group_id = ${organizationId} and archived_at is null for no key update`;
    if (!project) throw new HttpError('Choose an active project in this organization.', 400);
    if (alreadyDefault) return project.name;

    await sql`update public.organization_groups set default_project_id = ${newDefaultProjectId} where id = ${organizationId}`;
    // Keep organization-wide connections anchored to this organization even if
    // the previous default is later transferred or deleted.
    await sql`update private.mcp_oauth_authorization_codes set organization_id = ${newDefaultProjectId}
      where organization_group_id = ${organizationId}`;
    await sql`update private.mcp_oauth_refresh_tokens set organization_id = ${newDefaultProjectId}
      where organization_group_id = ${organizationId}`;
    await sql`update private.mcp_oauth_access_tokens
      set signed_organization_id = coalesce(signed_organization_id, organization_id), organization_id = ${newDefaultProjectId}
      where organization_group_id = ${organizationId}`;
    // Keep organization activity in its own history when the old project moves.
    await sql`update public.audit_events audit set organization_id = ${newDefaultProjectId}
      where audit.organization_id = ${currentDefaultProjectId} and audit.provider = 'cloud' and (
        audit.event = 'subscription_updated'
        or audit.tool in ('organization_create', 'organization_rename', 'organization_logo_update', 'organization_member_save',
          'organization_member_remove', 'organization_leave', 'organization_invitation_accept', 'setup_workspace_names', 'default_project_change')
        or (audit.tool = 'project_transfer' and audit.account_id <> audit.organization_id::text)
        or (audit.tool in ('member_invite', 'member_invitation_cancel') and exists (
          select 1 from private.member_invitations invitation where invitation.id::text = audit.account_id
            and invitation.organization_group_id = ${organizationId} and invitation.project_id is null
        ))
      )`;
    await sql`insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary, details)
      values (${newDefaultProjectId}, ${actorUserId}, 'settings_updated', 'cloud', 'default_project_change', '*',
        'Changed the organization default project', ${sql.json({ previousProjectId: currentDefaultProjectId, defaultProjectId: newDefaultProjectId })})`;
    return project.name;
  });
}

export async function listOrganizationProjects(userId: string, organizationId: string) {
  await requireOrganizationAdmin(userId, organizationId);
  return db()<Array<{ id: string; name: string; logoPath: string | null; archivedAt: Date | null; enabledAccounts: number; broken: number; waiting: number; openFindings: number }>>`
    select project.id, project.name, project.logo_path, project.archived_at,
      (select count(*)::int from public.connections c where c.organization_id = project.id and c.status = 'error') as broken,
      (select count(*)::int from public.pending_operations p where p.organization_id = project.id
        and p.consumed_at is null and p.expires_at > now()) as waiting,
      (select count(*)::int from public.findings f where f.organization_id = project.id and f.status = 'open') as open_findings,
      (select count(*)::int from public.organization_ad_accounts account where account.organization_id = project.id and account.enabled
        and private.provider_uses_ad_account_slot(account.provider)) as enabled_accounts
    from public.organizations project where project.organization_group_id = ${organizationId} order by project.created_at, project.id
  `;
}

export async function organizationActiveAccounts(projectId: string): Promise<number> {
  const rows = await db()<Array<{ count: number }>>`select count(*)::int as count
    from public.organization_ad_accounts account
    join public.organizations project on project.id = account.organization_id
    where project.organization_group_id = (select organization_group_id from public.organizations where id = ${projectId})
      and project.archived_at is null and account.enabled
      and private.provider_uses_ad_account_slot(account.provider)`;
  return rows[0]?.count ?? 0;
}

export async function listOrganizationTeam(userId: string, organizationId: string) {
  await requireOrganizationAdmin(userId, organizationId);
  const [members, grants] = await Promise.all([
    db()<Array<{ userId: string; email: string; displayName: string; avatarUrl: string | null; role: OrganizationRole }>>`
      select directory.*, private.profile_avatar_url(directory.user_id) as avatar_url
      from private.organization_group_member_directory(${organizationId}) directory`,
    db()<Array<{ userId: string; projectId: string; role: OrganizationRole }>>`
      select member.user_id, project.id as project_id, member.role from public.organization_memberships member
      join public.organizations project on project.id = member.organization_id where project.organization_group_id = ${organizationId}`,
  ]);
  return members.map(member => ({
    ...member,
    avatarUrl: safeProfileAvatarUrl(member.avatarUrl),
    projectRoles: Object.fromEntries(grants.filter(grant => grant.userId === member.userId).map(grant => [grant.projectId, grant.role])),
  }));
}

export async function renameCompany(userId: string, organizationId: string, name: string): Promise<void> {
  await db().begin(async sql => {
    await sql`select id from public.organization_groups where id = ${organizationId} for update`;
    const organization = await requireOrganizationAdmin(userId, organizationId, sql);
    await sql`update public.organization_groups set name = ${checkedName(name)} where id = ${organizationId}`;
    await sql`insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary)
      values (${organization.defaultProjectId}, ${userId}, 'settings_updated', 'cloud', 'organization_rename', '*', 'Renamed organization')`;
  });
}

export async function saveSetupWorkspaceNames(
  actorUserId: string,
  projectId: string,
  input: { organizationName: string; projectName: string; advance: boolean },
): Promise<void> {
  const organizationName = checkedName(input.organizationName);
  const projectName = checkedName(input.projectName);
  await db().begin(async sql => {
    const [company] = await sql<Array<{ id: string }>>`
      select id from public.organization_groups where default_project_id = ${projectId} for update`;
    if (!company) throw new HttpError('Only the first project can be named with its organization.', 404);
    await requireOrganizationAdmin(actorUserId, company.id, sql);
    const organizations = await sql`update public.organization_groups set name = ${organizationName}
      where id = ${company.id} and name is distinct from ${organizationName}`;
    const projects = await sql`update public.organizations set name = ${projectName}
      where id = ${projectId} and name is distinct from ${projectName}`;
    if (organizations.count || projects.count) await sql`
      insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary)
      values (${projectId}, ${actorUserId}, 'settings_updated', 'cloud', 'setup_workspace_names', '*', 'Updated workspace names during setup')`;
    if (input.advance) await sql`
      insert into public.organization_onboarding (organization_id, current_step) values (${projectId}, 'connect')
      on conflict (organization_id) do update set current_step = excluded.current_step
      where organization_onboarding.current_step = 'welcome'`;
  });
}

export async function validateMemberProjects(sql: postgres.Sql | postgres.TransactionSql, organizationId: string, role: OrganizationRole, projectIds: string[]) {
  if (['owner', 'admin'].includes(role)) return;
  if (!projectIds.length) throw new HttpError('Select at least one project for this member.', 400);
  const projects = await sql<Array<{ id: string }>>`select id from public.organizations
    where organization_group_id = ${organizationId} and archived_at is null`;
  if (projectIds.some(id => !projects.some(project => project.id === id))) throw new HttpError('A selected project is no longer available in this organization.', 403);
}

export async function saveOrganizationMember(input: {
  actorUserId: string; organizationId: string; userId: string;
  role: OrganizationRole; projectIds: string[]; existingOnly?: boolean; acceptedBy?: string;
}, transaction?: postgres.TransactionSql): Promise<void> {
  const target = input.userId;
  const write = async (sql: postgres.TransactionSql) => {
    await sql`select id from public.organization_groups where id = ${input.organizationId} for update`;
    const organization = await requireOrganizationAdmin(input.actorUserId, input.organizationId, sql);
    const existing = await sql<Array<{ role: OrganizationRole }>>`select role from public.organization_group_memberships
      where organization_group_id = ${input.organizationId} and user_id = ${target}`;
    if (input.existingOnly) {
      if (!existing.length) throw new HttpError('This person must accept an invitation before you can edit access.', 409);
      if (input.role === 'owner' && existing[0]?.role !== 'owner') throw new HttpError('The member must accept an ownership invitation.', 409);
    }
    if (organization.role !== 'owner' && (['owner', 'admin'].includes(input.role) || ['owner', 'admin'].includes(existing[0]?.role ?? ''))) {
      throw new HttpError('Only an owner can manage organization owners or admins.', 403);
    }
    if (existing[0]?.role === 'owner' && input.role !== 'owner') {
      const owners = await sql<Array<{ count: number }>>`select count(*)::int as count from public.organization_group_memberships
        where organization_group_id = ${input.organizationId} and role = 'owner'`;
      if (owners[0]!.count <= 1) throw new HttpError('The last organization owner cannot be demoted.', 409);
    }
    await requireEditingSeat(sql, organization.defaultProjectId, input.role, target, input.acceptedBy ?? input.actorUserId);
    const projectIds = ['owner', 'admin'].includes(input.role) ? [] : [...new Set(input.projectIds)];
    await validateMemberProjects(sql, input.organizationId, input.role, projectIds);
    // A person can have a different role in each project. Changing which projects they see keeps those
    // roles; only a new organization role replaces them.
    const keepRoles = input.role === existing[0]?.role;
    // Archived projects cannot be selected, so their roles also stay until the organization role changes.
    const replaced = sql`select id from public.organizations
      where organization_group_id = ${input.organizationId} ${keepRoles ? sql`and archived_at is null` : sql``}`;
    const current = await sql<Array<{ projectId: string; role: OrganizationRole }>>`
      select organization_id as project_id, role from public.organization_memberships
      where user_id = ${target} and organization_id in (${replaced})`;
    const projects = projectIds.map(projectId => ({
      projectId, role: (keepRoles ? current.find(access => access.projectId === projectId)?.role : undefined) ?? input.role,
    }));
    if (organization.role !== 'owner' && current.some(access => ['owner', 'admin'].includes(access.role)
      && projects.find(project => project.projectId === access.projectId)?.role !== access.role)) {
      throw new HttpError('Only an owner can change or remove a project admin.', 403);
    }
    if (input.existingOnly && !keepRoles) await sql`
      update private.member_invitations set canceled_at = now() where organization_group_id = ${input.organizationId}
        and recipient_user_id = ${target} and previous_role is not null and canceled_at is null and accepted_at is null`;
    await sql`insert into public.organization_group_memberships (organization_group_id, user_id, role)
      values (${input.organizationId}, ${target}, ${input.role}) on conflict (organization_group_id, user_id) do update set role = excluded.role`;
    await sql`delete from public.organization_memberships where user_id = ${target} and organization_id in (${replaced})`;
    if (!['owner', 'admin'].includes(input.role)) {
      for (const { projectId, role } of projects) await sql`insert into public.organization_memberships (organization_id, user_id, role)
        values (${projectId}, ${target}, ${role})`;
    }
    await sql`update private.mcp_oauth_access_tokens token set revoked_at = now() where token.user_id = ${target}
      and token.organization_group_id is null
      and token.organization_id in (select id from public.organizations where organization_group_id = ${input.organizationId})
      and not exists (select 1 from private.project_memberships access where access.organization_id = token.organization_id and access.user_id = ${target})`;
    await sql`update private.mcp_oauth_refresh_tokens token set revoked_at = now() where token.user_id = ${target}
      and token.organization_group_id is null
      and token.organization_id in (select id from public.organizations where organization_group_id = ${input.organizationId})
      and not exists (select 1 from private.project_memberships access where access.organization_id = token.organization_id and access.user_id = ${target})`;
    await sql`update private.mcp_oauth_authorization_codes code set consumed_at = coalesce(consumed_at, now()) where code.user_id = ${target}
      and code.organization_group_id is null
      and code.organization_id in (select id from public.organizations where organization_group_id = ${input.organizationId})
      and not exists (select 1 from private.project_memberships access where access.organization_id = code.organization_id and access.user_id = ${target})`;
    await sql`insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary, details)
      values (${organization.defaultProjectId}, ${input.acceptedBy ?? input.actorUserId}, 'member_role_updated', 'cloud',
        ${input.acceptedBy ? 'organization_invitation_accept' : 'organization_member_save'}, ${target},
        ${input.acceptedBy ? 'Accepted organization invitation' : 'Updated organization membership and project access'},
        ${sql.json({ role: input.role, projectIds, projects } as never)})`;
    await revokeKeysWithoutAdmin(sql, { organizationId: input.organizationId, userId: target, actorUserId: input.acceptedBy ?? input.actorUserId });
  };
  if (transaction) await write(transaction);
  else await db().begin(write);
}

export async function removeCompanyMember(actorUserId: string, organizationId: string, targetUserId: string): Promise<void> {
  await removeCompanyMembership(actorUserId, organizationId, targetUserId, 'admin');
}

export function leaveCompany(actorUserId: string, organizationId: string): Promise<string[]> {
  // Self-service never takes an editable target user ID.
  return removeCompanyMembership(actorUserId, organizationId, actorUserId, 'self');
}

async function removeCompanyMembership(actorUserId: string, organizationId: string, targetUserId: string, source: 'admin' | 'self'): Promise<string[]> {
  return db().begin(async sql => {
    // Serialize with invitations, role changes, project transfers and other departures.
    const [organization] = await sql<Array<{ defaultProjectId: string }>>`
      select default_project_id from public.organization_groups where id = ${organizationId} for update`;
    const admin = source === 'admin' ? await requireOrganizationAdmin(actorUserId, organizationId, sql) : undefined;
    const [target] = await sql<Array<{ role: OrganizationRole }>>`
      select role from public.organization_group_memberships
      where organization_group_id = ${organizationId} and user_id = ${targetUserId}`;
    if (!organization || !target) throw new HttpError(source === 'self' ? 'You are not a member of this organization.' : 'Member not found.', 404);
    if (admin && admin.role !== 'owner' && ['owner', 'admin'].includes(target.role)) throw new HttpError('Only an owner can remove owners or admins.', 403);
    if (target.role === 'owner') {
      const [otherOwner] = await sql`select 1 from public.organization_group_memberships
        where organization_group_id = ${organizationId} and role = 'owner' and user_id <> ${targetUserId} limit 1`;
      if (!otherOwner) throw new HttpError(source === 'self'
        ? 'The last organization owner cannot leave. Add another owner first.'
        : 'The last organization owner cannot be removed.', 409);
    }
    // Project-only consent and token exchanges lock the project row.
    const projectIds = (await sql<Array<{ id: string }>>`
      select id from public.organizations where organization_group_id = ${organizationId} order by id for no key update`).map(project => project.id);
    // A grant can bundle several organizations. Revoke that grant's tokens
    // rather than allowing access to return silently after a later rejoin.
    const grantIds = (await sql<Array<{ id: string }>>`
      select id from private.mcp_oauth_organization_grants
      where user_id = ${targetUserId} and organization_group_ids @> array[${organizationId}::uuid]`).map(grant => grant.id);
    const accessScope = sql`user_id = ${targetUserId} and (
      organization_id = any(${projectIds}::uuid[]) or organization_group_id = ${organizationId}
      or organization_grant_id = any(${grantIds}::uuid[]))`;

    await sql`update private.member_invitations set canceled_at = now() where organization_group_id = ${organizationId}
      and recipient_user_id = ${targetUserId} and canceled_at is null and accepted_at is null`;
    await sql`delete from public.organization_memberships where user_id = ${targetUserId}
      and organization_id = any(${projectIds}::uuid[])`;
    await sql`delete from public.organization_group_memberships where organization_group_id = ${organizationId} and user_id = ${targetUserId}`;
    await sql`update private.mcp_oauth_access_tokens set revoked_at = now() where ${accessScope} and revoked_at is null`;
    await sql`update private.mcp_oauth_refresh_tokens set revoked_at = now() where ${accessScope} and revoked_at is null`;
    await sql`update private.mcp_oauth_authorization_codes set consumed_at = now() where ${accessScope} and consumed_at is null`;
    await sql`insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary)
      values (${organization.defaultProjectId}, ${actorUserId}, 'member_removed', 'cloud',
        ${source === 'self' ? 'organization_leave' : 'organization_member_remove'}, ${targetUserId},
        ${source === 'self' ? 'Left organization and revoked project access' : 'Removed member and revoked project access'})`;
    await revokeKeysWithoutAdmin(sql, { organizationId, userId: targetUserId, actorUserId });
    return projectIds;
  });
}
