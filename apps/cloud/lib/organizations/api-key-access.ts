import 'server-only';
import type postgres from 'postgres';

/**
 * An API key acts without a person, so it must not outlive the admin access that created it.
 * Call inside the transaction that changed the person's access, with the organization locked.
 */
export async function revokeKeysWithoutAdmin(sql: postgres.TransactionSql, { organizationId, userId, actorUserId }: {
  organizationId: string; userId: string; actorUserId: string | null;
}): Promise<void> {
  // Reads the memberships directly: private.project_memberships leaves out archived projects.
  const keys = await sql<Array<{ projectId: string; keyPrefix: string }>>`
    update public.api_keys api_key set revoked_at = now()
    from public.organizations project
    where project.id = api_key.organization_id and project.organization_group_id = ${organizationId}
      and api_key.created_by = ${userId} and api_key.revoked_at is null
      and not exists (select 1 from public.organization_group_memberships member
        where member.organization_group_id = ${organizationId} and member.user_id = ${userId} and member.role in ('owner', 'admin'))
      and not exists (select 1 from public.organization_memberships member
        where member.organization_id = project.id and member.user_id = ${userId} and member.role in ('owner', 'admin'))
    returning api_key.organization_id as project_id, api_key.key_prefix`;
  for (const key of keys) await sql`
    insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary)
    values (${key.projectId}, ${actorUserId}, 'api_key_revoked', 'cloud', 'api_key_revoke', '*',
      ${`Revoked API key ${key.keyPrefix}… because its creator no longer manages this project`})`;
}
