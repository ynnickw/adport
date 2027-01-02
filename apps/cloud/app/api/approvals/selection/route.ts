import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { enforceRateLimit } from '@/lib/repository';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { applySelection, selectionReceipt } from '@/lib/runtime/approval-selection';
import { fixedError, HttpError, isSameOrigin, noStoreJson } from '@/lib/http';

export const maxDuration = 300;
const input = z.strictObject({ projectId: z.uuid(), requestId: z.uuid(), pendingIds: z.array(z.uuid()).min(2).max(20) });

export async function POST(request: Request) {
  try {
    if (request.headers.has('authorization') || !isSameOrigin(request)) throw new HttpError('Sign in to the dashboard.', 403);
    const parsed = input.safeParse(await request.json().catch(() => null));
    if (!parsed.success || new Set(parsed.data.pendingIds).size !== parsed.data.pendingIds.length) throw new HttpError('Select 2 to 20 distinct previews.', 400);
    const { projectId, requestId, pendingIds } = parsed.data;
    const principal = await sessionPrincipal(projectId);
    if (principal.organizationId !== projectId || !principal.userId || !principal.role || principal.role === 'viewer'
      || principal.apiKeyId || principal.oauthTokenId || !principal.scopes.includes('tools:write')) throw new HttpError('Project write access required.', 403);
    if (!await enforceRateLimit(`approval:${projectId}:${principal.userId}`, 60)) throw new HttpError('Too many approvals. Try again in a minute.', 429);
    const receipt = () => selectionReceipt(principal, requestId, pendingIds);
    const existing = await receipt();
    if (existing) return noStoreJson({ results: existing });
    try {
      await applySelection(principal, await createTenantRuntime(principal, { surface: 'dashboard' }), requestId, pendingIds);
    } catch (error) {
      const concurrent = await receipt();
      if (concurrent) return noStoreJson({ results: concurrent });
      throw error;
    }
    return noStoreJson({ results: await receipt() });
  } catch (error) {
    return fixedError('approval selection', error, 'Check the audit history before trying again.', 500);
  }
}
