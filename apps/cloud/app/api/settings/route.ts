import { z } from 'zod';
import { policySchema } from '@adport/core';
import { sessionPrincipal } from '@/lib/auth/principal';
import { updateOrganizationSettings } from '@/lib/organizations/tenant-admin';
import { apiError, HttpError, noStoreJson } from '@/lib/http';

const inputSchema = z
  .object({
    organizationId: z.string().uuid(),
    policy: policySchema,
    openedPolicy: policySchema.optional(),
  });

export async function PATCH(request: Request) {
  try {
    const input = inputSchema.parse(await request.json());
    const principal = await sessionPrincipal(input.organizationId);
    await updateOrganizationSettings(principal, input.policy, input.openedPolicy);
    return noStoreJson({
      updated: true,
      policy: input.policy,
    });
  } catch (error) {
    return apiError(error, error instanceof HttpError ? error.status : 403);
  }
}
