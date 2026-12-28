import 'server-only';
import type postgres from 'postgres';
import { db } from '@/lib/db';
import type { CloudProvider } from '../types';

/** One Google sign-in covers all of these: Google withdraws them together. */
const GOOGLE_PROVIDERS: CloudProvider[] = ['google', 'gtm', 'ga4', 'gsc'];

/**
 * A platform can withdraw a person's access for the whole app, which also ends that person's other connections.
 * Most platforms do not tell Adport who signed in, so a connection counts as the same login when it belongs to the
 * same organization or was made by the same Adport user. `removing: 'project'` leaves out the project's own connections.
 */
export async function loginUsedElsewhere(
  provider: CloudProvider, connectionId: string, removing: 'connection' | 'project', sql: postgres.Sql | postgres.TransactionSql = db(),
): Promise<boolean> {
  const providers = GOOGLE_PROVIDERS.includes(provider) ? GOOGLE_PROVIDERS : [provider];
  const others = await sql`
    select 1 from public.connections removed
    join public.organizations project on project.id = removed.organization_id
    join public.connections other on other.id <> removed.id and other.provider in ${sql(providers)}
    join public.organizations other_project on other_project.id = other.organization_id
    where removed.id = ${connectionId}
      and (other.connected_by = removed.connected_by or other_project.organization_group_id = project.organization_group_id)
      ${removing === 'project' ? sql`and other.organization_id <> removed.organization_id` : sql``}
    limit 1`;
  return others.length > 0;
}
