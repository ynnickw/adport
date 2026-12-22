import 'server-only';
import { db } from '@/lib/db';
import type { TenantPrincipal } from '../types';
import { recommendUpgradePlan, type PlanRequirements, type UpgradePlanId } from './plan-limit';
import { HttpError } from '@/lib/http';
import type postgres from 'postgres';
import catalog from './plan-catalog.json';

export const PLAN_IDS = ['reader', 'operator', 'premium', 'agency', 'enterprise'] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type BillingInterval = 'monthly' | 'annual';
export type SubscriptionStatus = 'active' | 'trialing' | 'past_due' | 'canceled' | 'incomplete' | 'unpaid' | 'paused' | 'incomplete_expired';

export function subscriptionHasAccess(status: string): boolean {
  return ['active', 'trialing', 'past_due'].includes(status);
}

export function subscriptionEnded(status: string): boolean {
  return status === 'canceled' || status === 'incomplete_expired';
}

export interface PlanDefinition {
  id: PlanId;
  name: string;
  monthlyPriceEur: number | null;
  annualPriceEur: number | null;
  maxActiveAccounts: number | null;
  /** Owners, admins, and members with editing access. Read-only viewers are free. */
  maxMembers: number | null;
  maxRetentionDays: number;
  /** Enabled alerts across the organization, and how often each is checked. */
  maxAlerts: number | null;
  alertCheckHours: number;
  /** Enabled report schedules across the organization. */
  maxScheduledReports: number | null;
  writeAccess: boolean;
  clientWorkspaces: boolean;
  samlSso: boolean;
}

// Public marketing pages are generated from this same catalog.
// Stable IDs preserve existing subscriptions and OAuth entitlement checks.
export const PLANS: Record<PlanId, PlanDefinition> = catalog as Record<PlanId, PlanDefinition>;

export interface OrganizationEntitlement {
  billingOrganizationId?: string;
  managedAnnual?: boolean;
  billingProvider?: string | null;
  plan: PlanDefinition;
  status: SubscriptionStatus;
  providerCustomerId: string | null;
  providerSubscriptionId: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  cancelAt?: Date | null;
  canceledAt?: Date | null;
  cancellationReason?: string | null;
}

export async function getOrganizationEntitlement(organizationId: string, sql: postgres.Sql | postgres.TransactionSql = db()): Promise<OrganizationEntitlement> {
  const rows = await sql<Array<{
    plan: PlanId;
    status: SubscriptionStatus;
    providerCustomerId: string | null;
    providerSubscriptionId: string | null;
    currentPeriodEnd: Date | null;
    cancelAtPeriodEnd: boolean;
    cancelAt: Date | null;
    canceledAt: Date | null;
    cancellationReason: string | null;
    freeAccountLimit: number;
    managedAnnual: boolean;
    maxAccounts: number | null;
    maxEditors: number | null;
    billingOrganizationId: string;
    billingProvider: string | null;
  }>>`
    select contract.organization_id is not null as managed_annual, contract.max_accounts, contract.max_editors,
      subscription.plan, subscription.status, subscription.billing_provider, subscription.provider_customer_id, subscription.provider_subscription_id,
      subscription.current_period_end, subscription.cancel_at_period_end, subscription.cancel_at,
      subscription.canceled_at, subscription.cancellation_reason, project.organization_group_id as billing_organization_id,
      private.free_account_limit(project.organization_group_id) as free_account_limit
    from public.organizations project
    join public.organization_subscriptions subscription on subscription.organization_id = project.organization_group_id
    left join private.annual_contracts contract on contract.organization_id = subscription.organization_id
    where project.id = ${organizationId} and project.archived_at is null
    limit 1
  `;
  const subscription = rows[0] ?? {
    plan: 'reader' as const,
    status: 'active' as const,
    providerCustomerId: null,
    providerSubscriptionId: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
  };
  const entitledPlan = subscriptionHasAccess(subscription.status) ? subscription.plan : 'reader';
  const plan = entitledPlan === 'reader' && rows[0]?.freeAccountLimit
    ? { ...PLANS.reader, maxActiveAccounts: rows[0].freeAccountLimit }
    : entitledPlan === 'enterprise' && rows[0]?.managedAnnual
      ? { ...PLANS.enterprise, maxActiveAccounts: rows[0].maxAccounts, maxMembers: rows[0].maxEditors }
      : PLANS[entitledPlan];
  return { ...subscription, plan };
}

export async function applyPlanToPrincipal(principal: TenantPrincipal): Promise<TenantPrincipal> {
  const [entitlement, membership] = await Promise.all([
    getOrganizationEntitlement(principal.organizationId),
    principal.userId && !principal.role
      ? db()<Array<{ role: NonNullable<TenantPrincipal['role']> }>>`
          select role from private.project_memberships
          where organization_id = ${principal.organizationId} and user_id = ${principal.userId}
          limit 1
        `
      : Promise.resolve([]),
  ]);
  if (principal.userId && !principal.role && !membership.length) throw new HttpError('Project access has been revoked.', 403);
  const role = principal.role ?? membership[0]?.role;
  const writeAllowed = await canWriteOnPlan(entitlement.plan, principal.organizationId, principal.userId, role);
  return {
    ...principal,
    role,
    grantedScopes: principal.grantedScopes ?? principal.scopes,
    entitlement: {
      planId: entitlement.plan.id,
      planName: entitlement.plan.name,
      writeAccess: entitlement.plan.writeAccess,
    },
    scopes: principal.scopes.filter((scope) => scope !== 'tools:write' || writeAllowed),
  };
}

export async function canWriteOnPlan(plan: PlanDefinition, organizationId: string, userId: string | undefined, role: TenantPrincipal['role']): Promise<boolean> {
  let writeAllowed = plan.writeAccess && role !== 'viewer';
  if (writeAllowed && userId && plan.maxMembers !== null) {
    // A downgrade must not leave more people writing than the paid seat allowance.
    // Preserve membership/admin rights; extra editors retain read-only ad access.
    const seats = await db()<Array<{ userId: string }>>`
      select member.user_id from public.organization_group_memberships member
      join public.organizations project on project.organization_group_id = member.organization_group_id
      where project.id = ${organizationId} and member.role <> 'viewer'
      order by case member.role when 'owner' then 0 when 'admin' then 1 else 2 end, member.created_at, member.user_id
      limit ${plan.maxMembers}`;
    writeAllowed = seats.some(seat => seat.userId === userId);
  }
  return writeAllowed;
}

export function formatPlanLimit(value: number | null, unit: string): string {
  if (value === null) return `Unlimited ${unit}`;
  return `${value} ${value === 1 ? unit.replace(/s$/, '') : unit}`;
}

export function recommendedUpgradePlan(plan: PlanId, required?: PlanRequirements): UpgradePlanId {
  return recommendUpgradePlan(plan, required);
}
