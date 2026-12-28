import { captureProductEvent } from '@/lib/product-analytics/product-analytics';
import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { rememberSelection, saveAccountSelection } from '@/lib/connections/account-selection';
import { apiError, noStoreJson, readInput } from '@/lib/http';
import { getOrganizationEntitlement } from '@/lib/billing/plans';

const schema = z.object({
  organizationId: z.string().uuid(),
  selectionId: z.string().uuid(),
  accountIds: z.array(z.string().min(1).max(255)).max(10000),
  pageIds: z.array(z.string().regex(/^\d+$/)).max(500).optional(),
  draft: z.literal(true).optional(),
  enableAccess: z.boolean().optional(),
}).strict();

export async function POST(request: Request) {
  try {
    const input = await readInput(request, schema);
    const principal = await sessionPrincipal(input.organizationId);
    if (input.draft) {
      await rememberSelection(principal, input.selectionId, { accountIds: input.accountIds, pageIds: input.pageIds ?? [] });
      return noStoreJson({ saved: true });
    }
    const entitlement = input.enableAccess ? await getOrganizationEntitlement(principal.organizationId) : undefined;
    const result = await saveAccountSelection(principal, input.selectionId, input.accountIds, input.pageIds, entitlement ? {
      maxActiveAccounts: entitlement.plan.maxActiveAccounts, currentPlan: entitlement.plan.name,
      currentPlanId: entitlement.plan.id,
    } : undefined);
    if (result.provider) {
      captureProductEvent(principal, { event: 'account_selection_saved', provider: result.provider, enabled: result.enabledCount > 0 });
      if (result.enabledCount) captureProductEvent(principal, { event: 'account_access_changed', provider: result.provider, enabled: true });
    }
    return noStoreJson(result);
  } catch (error) {
    return apiError(error);
  }
}
