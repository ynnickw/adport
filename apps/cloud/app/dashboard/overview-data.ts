import { cache } from 'react';
import type { AuditFinding } from '@adport/core';
import { usesAdAccountSlot } from '@/lib/connections/providers';
import { db } from '@/lib/db';
import { countPendingOperations } from '@/lib/repository';

// Request-scoped only. The shell and overview need the same count, never the
// encrypted operations or previews fetched by the approval queue.
export const pendingCount = cache((projectId: string) => countPendingOperations(projectId));

export async function overviewAccounts(projectId: string) {
  const rows = await db()<Array<{ provider: string; usable: boolean }>>`
    select account.provider, bool_or(account.enabled and connection.status = 'connected'
      and connection.account_selection_id is null) as usable
    from public.organization_ad_accounts account
    left join public.connections connection on connection.id = account.connection_id
      and connection.organization_id = account.organization_id and connection.provider = account.provider
    where account.organization_id = ${projectId}
    group by account.provider order by account.provider
  `;
  return { hasInventory: rows.some(row => usesAdAccountSlot(row.provider)), providers: rows.filter(row => row.usable).map(row => row.provider) };
}

export async function firstOpenFinding(projectId: string) {
  const [row] = await db()<Array<{ finding: AuditFinding; total: number }>>`
    select finding, count(*) over ()::int as total from public.findings
    where organization_id = ${projectId} and status = 'open'
    order by case severity when 'critical' then 0 when 'warn' then 1 else 2 end, updated_at desc
    limit 1
  `;
  return row;
}
