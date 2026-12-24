import 'server-only';
import type { ApprovalStatus } from '@adport/core';
import { db } from '../db';
import { PostgresPendingStore } from '../repository';
import type { TenantPrincipal } from '../types';
import { listMcpProjects } from './oauth-repository';

/** Cards know a preview's ID, not its project. Look only in projects this connection may use. */
export async function readApprovalState(principal: TenantPrincipal, pendingId: string): Promise<ApprovalStatus | undefined> {
  const projectIds = principal.oauthProjectIds ?? (principal.oauthOrganizationGroupId
    ? (await listMcpProjects(principal)).map(project => project.id) : [principal.organizationId]);
  const [pending] = await db()<Array<{ organizationId: string }>>`
    select organization_id from public.pending_operations
    where id = ${pendingId} and organization_id = any(${projectIds}::uuid[])
  `;
  return pending && new PostgresPendingStore({ ...principal, organizationId: pending.organizationId }).state(pendingId);
}
