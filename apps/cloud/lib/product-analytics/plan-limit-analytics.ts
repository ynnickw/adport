import 'server-only';
import { captureProductEvent } from './product-analytics';
import type { TenantPrincipal } from '../types';
import type { PlanLimitDetails } from '../billing/plan-limit';

/** Track actual entitlement rejections, not a catalog listing or a capacity check. */
export function capturePlanLimitReached(principal: Pick<TenantPrincipal, 'userId' | 'organizationId'>, limit: Pick<PlanLimitDetails, 'kind' | 'recommendedPlan'>, surface: 'dashboard' | 'mcp' | 'api'): void {
  captureProductEvent({ userId: principal.userId, organizationId: principal.organizationId }, { event: 'plan_limit_reached', limit_kind: limit.kind, recommended_plan: limit.recommendedPlan, surface });
}
