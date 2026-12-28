import { captureProductEvent } from '@/lib/product-analytics/product-analytics';
import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { recommendUpgradePlan } from '@/lib/billing/plan-limit';
import { getOrganizationEntitlement } from '@/lib/billing/plans';
import { setOrganizationAdAccountEnabled } from '@/lib/repository';
import { isCloudProvider } from '@/lib/types';
import { apiError, HttpError, noStoreJson, readInput } from '@/lib/http';

const inputSchema = z.object({
  organizationId: z.string().uuid(),
  provider: z.string(),
  accountId: z.string().min(1).max(255),
  enabled: z.boolean(),
});

export async function POST(request: Request) {
  try {
    const input = await readInput(request, inputSchema);
    if (!isCloudProvider(input.provider)) throw new HttpError('Unknown provider.', 400);
    const principal = await sessionPrincipal(input.organizationId);
    const entitlement = await getOrganizationEntitlement(principal.organizationId);
    await setOrganizationAdAccountEnabled({
      principal,
      provider: input.provider,
      accountId: input.accountId,
      enabled: input.enabled,
      maxActiveAccounts: entitlement.plan.maxActiveAccounts,
      currentPlan: entitlement.plan.name,
      recommendedPlan: recommendUpgradePlan(entitlement.plan.id),
    });
    captureProductEvent(principal, { event: 'account_access_changed', provider: input.provider, enabled: input.enabled });
    return noStoreJson({ updated: true });
  } catch (error) {
    return apiError(error);
  }
}
