import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { WritePreview } from '@adport/core';
import { sessionPrincipal } from '@/lib/auth/principal';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { providerLabel } from '@/lib/connections/providers';
import { enforceRateLimit, PostgresFindingsStore } from '@/lib/repository';
import { ADMIN_APPROVAL_NOTE, mayApprove } from '@/lib/brief/access';
import { fixedError, HttpError, isSameOrigin, logFailure, noStoreJson, refusedChange } from '@/lib/http';

const finding = z.object({ id: z.string().min(1).max(1024), updatedAt: z.string().datetime() });
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('audit') }).strict(),
  finding.extend({ action: z.literal('dismiss') }).strict(),
  finding.extend({ action: z.literal('preview') }).strict(),
  finding.extend({ action: z.literal('apply'), pending: z.uuid() }).strict(),
]);
const fail = (error: string, status = 400) => noStoreJson({ error }, status);

export async function POST(request: Request) {
  if (request.headers.has('authorization') || !isSameOrigin(request)) return fail('Sign in to continue.', 403);
  const project = z.uuid().safeParse(new URL(request.url).searchParams.get('projectId'));
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !project.success) return fail('Invalid request.');
  const input = parsed.data;
  try {
    const principal = await sessionPrincipal(project.data);
    if (!principal.userId || principal.organizationId !== project.data || !principal.role || principal.role === 'viewer'
      || !principal.scopes.includes('tools:write') || principal.apiKeyId || principal.oauthTokenId) return fail('Project write access required.', 403);
    if (!await enforceRateLimit(`findings:${project.data}:${principal.userId}`, 20)) return fail('Try again in a minute.', 429);
    const runtime = await createTenantRuntime(principal, { surface: 'dashboard', dashboardOperationId: input.action === 'apply' ? input.pending : undefined });
    if (input.action === 'audit') {
      const result = await runtime.registry.call('audit_run', { date_range: 'last_30_days' }, runtime.ctx) as { evaluatedAccounts: number; findings: unknown[]; errors: Array<{ provider: string; missing?: string }> };
      const missing = [...new Set(result.errors.flatMap(error => error.missing ?? []))];
      const unread = [...new Set(result.errors.filter(error => !error.missing).map(error => providerLabel(error.provider)))];
      return noStoreJson({ message: `Accounts evaluated: ${result.evaluatedAccounts}. Findings from this run: ${result.findings.length}.${missing.map(sentence => ` ${sentence}`).join('')}${unread.length ? ` Could not be checked completely: ${unread.join(', ')}. Check these connections and run the audit again.` : ''}` });
    }
    const current = await new PostgresFindingsStore(project.data).get(input.id);
    if (!current || current.status !== 'open' || current.updatedAt !== input.updatedAt) return fail('Finding changed. Refresh to review it again.', 409);
    if (input.action === 'dismiss') {
      await runtime.registry.call('recommendation_dismiss', { finding_id: current.id }, runtime.ctx);
      return noStoreJson({ message: 'Finding dismissed.' });
    }
    // Only the exact provider-declared pause is supported. Never take a tool or payload from the browser.
    const pause = runtime.ctx.providers.get(current.provider).standardActions?.().pauseCampaign?.(current.accountId, current.entity.id);
    if (!pause || current.entity.level !== 'campaign' || !isDeepStrictEqual(pause, current.proposedAction)) return fail('Run a new audit before previewing this change.', 409);
    const approvable = mayApprove(runtime.ctx.engine.policy, pause.tool, principal.role);
    if (input.action === 'apply' && !approvable) return fail(ADMIN_APPROVAL_NOTE, 403);
    const { result } = await runtime.registry.call('recommendation_apply', {
      finding_id: current.id, ...(input.action === 'apply' ? { pending_operation_id: input.pending } : {}),
    }, runtime.ctx) as { result: { status: string; applied: boolean; pending_operation_id: string; expires_at: string; preview: WritePreview; result?: { warnings?: string[] } } };
    if (input.action === 'preview' && result.status === 'pending_validation') {
      const { summary, changes, coercions, notes, serverValidated } = result.preview;
      return noStoreJson({ preview: { summary, changes, coercions, notes, serverValidated, approvable, pending: result.pending_operation_id, expires: result.expires_at } });
    }
    if (!result.applied) return fail('Check History before retrying.', 409);
    return noStoreJson({ status: result.result?.warnings?.length ? 'applied_with_warnings' : 'applied' });
  } catch (error) {
    const refused = refusedChange(error);
    if (refused) return fail(refused, 409);
    if (input.action === 'apply' && !(error instanceof HttpError)) {
      logFailure('findings', error);
      return fail('Check History and the provider before retrying.', 409);
    }
    return fixedError('findings', error, 'Could not complete this request. Check access, connections and project policy.', 409);
  }
}
