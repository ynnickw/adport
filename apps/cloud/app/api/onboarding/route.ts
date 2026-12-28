import { captureProductEvent } from '@/lib/product-analytics/product-analytics';
import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { AGENT_IDS, ONBOARDING_STEPS, updateOnboardingState } from '@/lib/organizations/onboarding';
import { apiError, HttpError, noStoreJson, parseInput, readInput } from '@/lib/http';
import { getAssistantConnectionStatus } from '@/lib/assistants/assistant-connection';

const inputSchema = z.object({
  organizationId: z.string().uuid(),
  currentStep: z.enum(ONBOARDING_STEPS),
  selectedAgent: z.enum(AGENT_IDS).optional(),
  complete: z.boolean().optional(),
  skip: z.boolean().optional(),
  setupKind: z.enum(['first_project', 'new_project']).optional(),
});

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const agent = parseInput(z.enum(AGENT_IDS).optional(), params.get('agent') ?? undefined);
    const organizationId = parseInput(z.string().uuid(), params.get('organization_id') ?? undefined);
    return noStoreJson(await getAssistantConnectionStatus(await sessionPrincipal(organizationId), agent));
  }
  catch (error) { return apiError(error); }
}

export async function POST(request: Request) {
  try {
    const { organizationId, ...input } = await readInput(request, inputSchema);
    if (Boolean(input.complete) !== (input.currentStep === 'complete')) throw new HttpError('Completed onboarding must use the complete step and a verified connection.', 400);
    if (input.skip && (input.complete || input.currentStep === 'complete')) throw new HttpError('Skipped setup must preserve its current step.', 400);
    const principal = await sessionPrincipal(organizationId);
    await updateOnboardingState(principal, input);
    captureProductEvent(principal, { event: 'onboarding_progressed', step: input.currentStep, complete: input.complete ?? false, skipped: input.skip ?? false, setup_kind: input.setupKind, agent: input.selectedAgent });
    return noStoreJson({ updated: true });
  } catch (error) {
    return apiError(error);
  }
}
