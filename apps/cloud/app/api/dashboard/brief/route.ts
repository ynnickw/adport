import { z } from 'zod';
import { briefNoteAddSchema, briefNoteDeleteSchema, briefRulesSaveSchema, briefSaveSchema } from '@adport/core';
import { sessionPrincipal } from '@/lib/auth/principal';
import { mayApprove, RULES_TOOL } from '@/lib/brief/access';
import { refreshBudgets } from '@/lib/brief/run';
import { checkBudgetsSoon } from '@/lib/brief/service';
import { addNote, deleteNote, leaveBudgetEmails, saveBrief, saveRules, scheduleBudgetCheck } from '@/lib/brief/store';
import { env } from '@/lib/env';
import { apiError, noStoreJson } from '@/lib/http';
import { enforceRateLimit, recordAudit } from '@/lib/repository';

/** "Check now" waits for the ad platforms. */
export const maxDuration = 90;

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('save_brief'), brief: briefSaveSchema.strict() }).strict(),
  z.object({ action: z.literal('save_rules'), rules: briefRulesSaveSchema.strict() }).strict(),
  z.object({ action: z.literal('add_note'), note: briefNoteAddSchema.strict() }).strict(),
  z.object({ action: z.literal('delete_note'), ...briefNoteDeleteSchema.shape }).strict(),
  z.object({ action: z.literal('check_budgets') }).strict(),
  z.object({ action: z.literal('leave_budget_emails') }).strict(),
]);
const TOOLS = { save_brief: 'brief_save', save_rules: RULES_TOOL, add_note: 'brief_note_add', delete_note: 'brief_note_delete' } as const;
const fail = (error: string, status = 400) => noStoreJson({ error }, status);

export async function POST(request: Request) {
  if (request.headers.has('authorization') || request.headers.get('origin') !== new URL(env().ADPORT_CLOUD_BASE_URL).origin) return fail('Sign in to continue.', 403);
  const project = z.uuid().safeParse(new URL(request.url).searchParams.get('projectId'));
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !project.success) return fail('Check the values and try again.');
  const input = parsed.data;
  try {
    const principal = await sessionPrincipal(project.data);
    if (!principal.userId || principal.organizationId !== project.data) return fail('Project access required.', 403);
    if (!await enforceRateLimit(`brief:${project.data}:${principal.userId}`, 60)) return fail('Try again in a minute.', 429);
    if (input.action === 'leave_budget_emails') {
      await leaveBudgetEmails(project.data, principal.userId);
      return noStoreJson({ message: 'You no longer receive budget emails.' });
    }
    if (principal.role === 'viewer' || !principal.scopes.includes('tools:write')) return fail('Project write access required.', 403);
    if (input.action === 'check_budgets') {
      if (!await enforceRateLimit(`budget-check:${project.data}`, 2)) return fail('The budgets were just checked. Try again in a minute.', 429);
      await scheduleBudgetCheck(project.data);
      const { checked, failed, deferred } = await refreshBudgets(project.data);
      if (failed) return noStoreJson({ message: `${failed} of ${checked + failed + deferred} budgets could not be checked.` });
      return noStoreJson({ message: deferred ? 'This project has many accounts, so the check takes longer. Adport continues within the hour.'
        : checked ? 'Budgets checked.' : 'A check is already running. Refresh the page in a minute.' });
    }
    if (input.action === 'save_rules' && !mayApprove(RULES_TOOL, principal.role)) return fail('Only a project owner or admin can change monthly budgets and rules.', 403);
    let summary: string;
    if (input.action === 'save_rules') {
      const saved = await saveRules(principal, input.rules);
      if (saved.budgetsChanged) checkBudgetsSoon(project.data);
      summary = saved.summary;
    } else summary = (input.action === 'save_brief' ? await saveBrief(principal, input.brief)
      : input.action === 'add_note' ? await addNote(principal, input.note) : await deleteNote(principal, input.note_id)).summary;
    await recordAudit(principal, { event: 'settings_updated', provider: 'brief', tool: TOOLS[input.action], accountId: project.data, summary });
    return noStoreJson({ message: `${summary}.` });
  } catch (error) { return apiError(error); }
}
