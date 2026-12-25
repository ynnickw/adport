import { AdportError, approvableInDashboard } from '@adport/core';
import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { ADMIN_APPROVAL_NOTE, mayApprove } from '@/lib/brief/access';
import { enforceRateLimit, getOrganizationPolicy, PostgresPendingStore } from '@/lib/repository';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { env } from '@/lib/env';
import { apiError, HttpError, noStoreJson, refusedChange } from '@/lib/http';

/** An approved set can contain 100 platform changes. */
export const maxDuration = 300;

const CLOSED = 'This preview has expired or was already attempted. Check the audit history.';
const input = z.object({ projectId: z.string().uuid(), id: z.string().uuid() });

type Context = { params: Promise<{ id: string }> };

/** Only a signed-in person with write access decides about a preview, and only while it is open. */
async function openPreview(request: Request, { params }: Context) {
  if (request.headers.has('authorization') || request.headers.get('origin') !== new URL(env().ADPORT_CLOUD_BASE_URL).origin) {
    throw new HttpError('Sign in to the Adport dashboard to approve this change.', 403);
  }
  const parsed = input.safeParse({ projectId: new URL(request.url).searchParams.get('projectId'), id: (await params).id });
  if (!parsed.success) throw new HttpError('Choose a valid project and preview.', 400);
  const { projectId, id } = parsed.data;
  const principal = await sessionPrincipal(projectId);
  if (principal.organizationId !== projectId || !principal.userId || principal.role === 'viewer'
    || principal.apiKeyId || principal.oauthTokenId || !principal.scopes.includes('tools:write')) {
    throw new HttpError('You need write access to this project to approve changes.', 403);
  }
  if (!await enforceRateLimit(`approval:${projectId}:${principal.userId}`, 60)) {
    throw new HttpError('Too many approval requests. Try again in a minute.', 429);
  }
  const store = new PostgresPendingStore(principal), pending = await store.get(id);
  if (!pending || Date.parse(pending.expiresAt) <= Date.now()) throw new HttpError(CLOSED, 409);
  if (!approvableInDashboard(pending.op)) throw new HttpError('Confirm this change on the Accounts page, where it was prepared.', 409);
  return { principal, store, pending, id };
}

export async function POST(request: Request, context: Context) {
  try {
    const { principal, pending, id } = await openPreview(request, context);
    const runtime = await createTenantRuntime(principal, { surface: 'dashboard', dashboardOperationId: id });
    // Checked before the approval is used up, so an admin can still approve it.
    if (!mayApprove(runtime.ctx.engine.policy, pending.op.tool, principal.role)) throw new HttpError(ADMIN_APPROVAL_NOTE, 403);
    // The browser sends only the preview ID. Reuse the native tool so account
    // authorization, provider validation, upload tracking, and audit all run.
    const result = await runtime.registry.call(pending.op.tool, {
      ...pending.op.payload, account_id: pending.op.accountId, pending_operation_id: id,
    }, runtime.ctx) as { applied?: boolean; result?: { warnings?: string[]; details?: { status?: string; processed?: boolean } } };
    if (result?.applied !== true) throw new HttpError('Application could not be confirmed. Check the audit history before trying again.', 502);
    const details = result.result?.details;
    return noStoreJson({
      status: details?.status === 'ACCEPTED_FOR_PROCESSING' && details.processed === false ? 'processing'
        : result.result?.warnings?.length ? 'applied_with_warnings' : 'applied',
    });
  } catch (error) {
    const refused = refusedChange(error);
    if (refused) return noStoreJson({ error: refused }, 409);
    if (error instanceof AdportError && error.details && typeof error.details === 'object'
      && 'approval_consumed' in error.details && error.details.approval_consumed === true) {
      return noStoreJson({ error: 'This approval was used. Check the audit history and provider before requesting another preview.' }, 409);
    }
    return apiError(error);
  }
}

/** Decline: the preview is closed and nothing reaches the platform. */
export async function DELETE(request: Request, context: Context) {
  try {
    const { principal, store, pending, id } = await openPreview(request, context);
    if (!mayApprove(await getOrganizationPolicy(principal.organizationId), pending.op.tool, principal.role)) throw new HttpError(ADMIN_APPROVAL_NOTE, 403);
    if (!await store.decline(id)) throw new HttpError(CLOSED, 409);
    return noStoreJson({ status: 'declined' });
  } catch (error) {
    return apiError(error);
  }
}
