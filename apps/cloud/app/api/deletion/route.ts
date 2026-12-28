import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { endOrganizationBilling } from '@/lib/billing/billing-checkout';
import { revokeGoogleToken } from '@/lib/connections/platforms/google-oauth';
import { loginUsedElsewhere } from '@/lib/connections/shared-login';
import { loadGoogleCredential } from '@/lib/repository';
import { createAdminClient } from '@/lib/supabase/admin';
import { db } from '@/lib/db';
import { apiError, noStoreJson } from '@/lib/http';
import { removeWorkspaceLogoObjects } from '@/lib/organizations/workspace-logos.server';

const schema = z.object({ organization_id: z.string().uuid(), confirmation: z.literal('DELETE') });

/** The organization is already gone here, so a failure is reported to the user instead of failing the request. */
async function deleteUnusedLogin(userId: string): Promise<boolean> {
  try {
    const memberships = await db()`select 1 from public.organization_group_memberships where user_id = ${userId} limit 1`;
    if (memberships.length) return true;
    const { error } = await createAdminClient().auth.admin.deleteUser(userId);
    if (error) throw error;
    return true;
  } catch (error) {
    console.error('Login was not deleted with the last organization of user', userId, error instanceof Error ? error.message : 'unknown error');
    return false;
  }
}

export async function POST(request: Request) {
  try {
    const input = schema.parse(await request.json());
    const principal = await sessionPrincipal(input.organization_id);
    if (principal.role !== 'owner') throw new Error('Only an organization owner can delete cloud data.');
    const credential = await loadGoogleCredential(principal.organizationId);
    const { logoPaths, organizationDeleted } = await db().begin(async sql => {
      await sql`select company.id from public.organization_groups company
        join public.organizations project on project.organization_group_id = company.id
        where project.id = ${principal.organizationId} for update of company`;
      const membership = await sql`select role from private.project_memberships
        where organization_id = ${principal.organizationId} and user_id = ${principal.userId!} and role = 'owner'`;
      if (!membership.length) throw new Error('Project owner access is required.');
      const siblings = await sql`select sibling.id from public.organizations project
        join public.organization_groups company on company.default_project_id = project.id
        join public.organizations sibling on sibling.organization_group_id = company.id and sibling.id <> project.id
        where project.id = ${principal.organizationId} limit 1`;
      if (siblings.length) throw new Error('This is the organization’s default project. Remove its other projects before deleting it.');
      const [target] = await sql<Array<{ billingOrganizationId: string; isDefault: boolean; projectLogo: string | null; organizationLogo: string | null }>>`
        select company.id as billing_organization_id, company.default_project_id = project.id as is_default, project.logo_path as project_logo, company.logo_path as organization_logo
        from public.organizations project join public.organization_groups company on company.id = project.organization_group_id
        where project.id = ${principal.organizationId}`;
      const { billingOrganizationId, isDefault, projectLogo, organizationLogo } = target!;
      if (isDefault) await endOrganizationBilling(sql, billingOrganizationId);
      if (credential && !await loginUsedElsewhere('google', credential.connectionId, 'project', sql)) await revokeGoogleToken(credential.refreshToken);
      await sql`insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary)
        values (${principal.organizationId}, ${principal.userId!}, 'deletion_requested', 'cloud', 'project_delete', '*', 'Project data deletion requested')`;
      // The membership trigger recalculates seats only while the project still exists.
      await sql`delete from public.organization_memberships where organization_id = ${principal.organizationId}`;
      await sql`delete from public.organizations where id = ${principal.organizationId}`;
      return { logoPaths: [projectLogo, isDefault ? organizationLogo : null].filter((path): path is string => Boolean(path)), organizationDeleted: isDefault };
    });
    await removeWorkspaceLogoObjects(logoPaths);
    const loginKept = organizationDeleted && !await deleteUnusedLogin(principal.userId!);
    return noStoreJson({ deleted: true, ...(loginKept ? { login_deletion_failed: true } : {}) });
  } catch (error) {
    return apiError(error, 403);
  }
}
