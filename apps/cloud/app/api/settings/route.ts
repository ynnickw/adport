import { z } from 'zod';
import { policySchema } from '@adport/core';
import { sessionPrincipal } from '@/lib/auth/principal';
import { updateOrganizationSettings } from '@/lib/organizations/tenant-admin';
import { apiError, noStoreJson, readInput } from '@/lib/http';

const inputSchema = z
  .object({
    organizationId: z.string().uuid(),
    policy: policySchema,
    openedPolicy: policySchema.optional(),
  });

export async function PATCH(request: Request) {
  try {
    const input = await readInput(request, inputSchema);
    const principal = await sessionPrincipal(input.organizationId);
    await updateOrganizationSettings(principal, input.policy, input.openedPolicy);
    return noStoreJson({
      updated: true,
      policy: input.policy,
    });
  } catch (error) {
    return apiError(error);
  }
}
