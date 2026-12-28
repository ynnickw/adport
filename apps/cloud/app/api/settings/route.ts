import { z } from 'zod';
import { policySchema } from '@adport/core';
import { sessionPrincipal } from '@/lib/auth/principal';
import { renameOrganization, updateOrganizationSettings } from '@/lib/organizations/tenant-admin';
import { apiError, HttpError, noStoreJson } from '@/lib/http';

const inputSchema = z
  .object({
    organizationId: z.string().uuid(),
    organizationName: z.string().trim().min(1).max(120).optional(),
    policy: policySchema.optional(),
    openedPolicy: policySchema.optional(),
  })
  .refine(
    (input) => input.organizationName !== undefined || input.policy !== undefined,
    { message: 'Provide organizationName or policy.' },
  );

export async function PATCH(request: Request) {
  try {
    const input = inputSchema.parse(await request.json());
    const principal = await sessionPrincipal(input.organizationId);
    if (input.organizationName !== undefined) await renameOrganization(principal, input.organizationName);
    if (input.policy !== undefined) await updateOrganizationSettings(principal, input.policy, input.openedPolicy);
    return noStoreJson({
      updated: true,
      ...(input.organizationName !== undefined ? { organizationName: input.organizationName.trim() } : {}),
      ...(input.policy !== undefined ? { policy: input.policy } : {}),
    });
  } catch (error) {
    return apiError(error, error instanceof HttpError ? error.status : 403);
  }
}
