import 'server-only';
import type { User } from '@supabase/supabase-js';
import type { createClient } from '@/lib/supabase/server';
import { db } from '@/lib/db';
import { getOrganizationEntitlement } from '@/lib/billing/plans';

export function workDomain(email: string) {
  const parts = email.trim().toLowerCase().split('@');
  if (parts.length !== 2 || !parts[0] || /\s/.test(parts[0]) || parts[1]!.length > 253) return;
  if (/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(parts[1]!)) return parts[1];
}

export async function samlConnection(email: string) {
  const domain = workDomain(email);
  if (!domain) return;
  const [connection] = await db()<Array<{ providerId: string; organizationGroupId: string; projectId: string }>>`
    select c.provider_id, c.organization_group_id, p.id as project_id
    from private.saml_connections c join public.organizations p on p.organization_group_id = c.organization_group_id
    where c.domain = ${domain} and p.archived_at is null limit 1`;
  if (!connection) return;
  const entitlement = await getOrganizationEntitlement(connection.projectId);
  if (entitlement.billingOrganizationId === connection.organizationGroupId && entitlement.plan.samlSso) return connection;
}

// Check the verified identity on each request, including sessions started outside the login form.
export async function verifiedUser(client: Awaited<ReturnType<typeof createClient>>) {
  const result = await client.auth.getUser();
  const user = result.data.user;
  if (!user || result.error || !isSamlUser(user)) return { ...result, samlGroup: undefined };
  const connection = await samlConnection(user.email ?? '');
  if (!connection || !user.identities?.some(identity => identity.provider === 'sso:' + connection.providerId)) {
    return { data: { user: null }, error: null, samlGroup: undefined };
  }
  return { ...result, samlGroup: connection.organizationGroupId };
}

function isSamlUser(user: User) {
  return user.app_metadata?.provider?.startsWith('sso:') || user.identities?.some(i => i.provider.startsWith('sso:'));
}
