import 'server-only';
import type postgres from 'postgres';
import { db } from '@/lib/db';
import { HttpError } from '@/lib/http';
import { getOrganizationEntitlement, recommendedUpgradePlan } from '../billing/plans';
import { PlanLimitError } from '../billing/plan-limit';
import { capturePlanLimitReached } from '../product-analytics/plan-limit-analytics';
import type { TenantPrincipal } from '../types';

export async function editingMemberCapacity(projectId: string, userId?: string, sql: postgres.Sql | postgres.TransactionSql = db()) {
  const [capacity] = await sql<Array<{ count: number; existing: boolean }>>`
    select private.organization_editing_member_count(project.organization_group_id)::int as count,
      exists (select 1 from public.organization_group_memberships member
        where member.organization_group_id = project.organization_group_id
          and member.user_id = ${userId ?? null}::uuid and member.role <> 'viewer') as existing
    from public.organizations project where project.id = ${projectId}`;
  return capacity ?? { count: 0, existing: false };
}

export async function lockProjectOrganization(projectId: string, sql: postgres.TransactionSql): Promise<string> {
  const [locked] = await sql<Array<{ id: string }>>`select company.id from public.organization_groups company
    join public.organizations project on project.organization_group_id = company.id
    where project.id = ${projectId} for update of company`;
  if (!locked) throw new HttpError('Project not found.', 404);
  const [project] = await sql<Array<{ organizationGroupId: string }>>`
    select organization_group_id from public.organizations where id = ${projectId}`;
  if (!project || project.organizationGroupId !== locked.id) throw new HttpError('This project has moved. Refresh and try again.', 409);
  return locked.id;
}

export async function requireEditingSeat(sql: postgres.TransactionSql, projectId: string, role: string, userId: string | undefined, actorUserId: string): Promise<void> {
  if (role === 'viewer') return;
  const entitlement = await getOrganizationEntitlement(projectId, sql);
  if (entitlement.plan.maxMembers === null) return;
  const members = await editingMemberCapacity(projectId, userId, sql);
  if (!members.existing && members.count >= entitlement.plan.maxMembers) {
    const error = new PlanLimitError({ kind: 'members', currentPlan: entitlement.plan.name,
      recommendedPlan: recommendedUpgradePlan(entitlement.plan.id, { members: members.count + 1 }),
      message: 'Your organization has reached its editing-member limit. Read-only viewers are free.' });
    capturePlanLimitReached({ userId: actorUserId, organizationId: projectId }, error.details, 'dashboard');
    throw error;
  }
}

export async function refuseWithoutEditingSeat(principal: TenantPrincipal): Promise<never> {
  const [{ plan }, members] = await Promise.all([
    getOrganizationEntitlement(principal.organizationId),
    editingMemberCapacity(principal.organizationId),
  ]);
  const error = new PlanLimitError({ kind: 'members', currentPlan: plan.name,
    recommendedPlan: recommendedUpgradePlan(plan.id, { members: members.count }),
    message: 'You do not have an editing seat on this plan, so your key cannot change ads. Upgrade or free an editing seat, or create the key without ad changes.' });
  capturePlanLimitReached(principal, error.details, 'dashboard');
  throw error;
}
