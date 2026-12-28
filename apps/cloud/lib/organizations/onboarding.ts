import 'server-only';
import { db } from '@/lib/db';
import { HttpError } from '@/lib/http';
import type { TenantPrincipal } from '../types';
import { getAssistantConnectionStatus } from '../assistants/assistant-connection';

export const ONBOARDING_STEPS = ['welcome', 'connect', 'accounts', 'agent', 'complete'] as const;
export const AGENT_IDS = ['chatgpt', 'codex', 'claude-code', 'claude', 'cursor', 'mcp'] as const;
type OnboardingStep = (typeof ONBOARDING_STEPS)[number];
type OnboardingAgent = (typeof AGENT_IDS)[number];

interface OnboardingState {
  currentStep: OnboardingStep;
  selectedAgent: OnboardingAgent | null;
  completedAt: Date | null;
  skippedAt: Date | null;
}

export async function getOnboardingState(organizationId: string): Promise<OnboardingState> {
  const rows = await db()<OnboardingState[]>`
    select current_step, selected_agent, completed_at, skipped_at
    from public.organization_onboarding
    where organization_id = ${organizationId}
    limit 1
  `;
  return rows[0] ?? { currentStep: 'welcome', selectedAgent: null, completedAt: null, skippedAt: null };
}

function requireOnboardingAdmin(principal: TenantPrincipal): void {
  if (!['owner', 'admin'].includes(principal.role ?? '')) throw new HttpError('Owner or admin access is required.', 403);
}

export async function updateOnboardingState(
  principal: TenantPrincipal,
  input: { currentStep: OnboardingStep; selectedAgent?: OnboardingAgent; complete?: boolean; skip?: boolean },
): Promise<void> {
  requireOnboardingAdmin(principal);
  if (input.currentStep === 'complete' || input.complete) {
    if (input.currentStep !== 'complete' || !input.complete || input.skip) throw new HttpError('Use Set up later to leave unfinished setup.', 400);
    const status = await getAssistantConnectionStatus(principal, input.selectedAgent);
    if (!status.hasAccounts || !status.verified) throw new HttpError('Enable an account and run a read in your assistant before finishing setup. You can also set up later.', 409);
  }
  await db()`
    insert into public.organization_onboarding (organization_id, current_step, selected_agent, completed_at, skipped_at)
    values (${principal.organizationId}, ${input.currentStep}, ${input.selectedAgent ?? null}, ${input.complete ? new Date() : null}, ${input.skip ? new Date() : null})
    on conflict (organization_id) do update set
      current_step = excluded.current_step,
      selected_agent = coalesce(excluded.selected_agent, organization_onboarding.selected_agent),
      completed_at = case when ${Boolean(input.complete)} then now() else organization_onboarding.completed_at end,
      skipped_at = case when ${Boolean(input.skip)} then now() else organization_onboarding.skipped_at end
  `;
}
