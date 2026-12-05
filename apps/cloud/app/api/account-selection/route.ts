import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { saveAccountSelection } from '@/lib/connections/account-selection';
import { apiError, noStoreJson } from '@/lib/http';
import { getOrganizationEntitlement } from '@/lib/billing/plans';

const schema = z.object({
  organizationId: z.string().uuid(),
  selectionId: z.string().uuid(),
  accountIds: z.array(z.string().min(1).max(255)).max(10000),
  pageIds: z.array(z.string().regex(/^\d+$/)).max(500).optional(),
  enableAccess: z.boolean().optional(),
}).strict();

export async function POST(request: Request) {
  try {
    const input = schema.parse(await request.json());
    const principal = await sessionPrincipal(input.organizationId);
    const entitlement = input.enableAccess ? await getOrganizationEntitlement(principal.organizationId) : undefined;
    return noStoreJson(await saveAccountSelection(principal, input.selectionId, input.accountIds, input.pageIds, entitlement ? {
      maxActiveAccounts: entitlement.plan.maxActiveAccounts, currentPlan: entitlement.plan.name,
      currentPlanId: entitlement.plan.id,
    } : undefined));
  } catch (error) {
    return apiError(error, 403);
  }
}
