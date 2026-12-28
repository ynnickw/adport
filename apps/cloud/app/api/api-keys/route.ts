import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { createApiKey, revokeApiKey } from '@/lib/repository';
import { listAssistantGrants } from '@/lib/assistants/assistant-tool-catalog';
import { db } from '@/lib/db';
import { refuseWithoutEditingSeat } from '@/lib/organizations/member-capacity';
import { apiError, HttpError, noStoreJson, parseInput, readInput } from '@/lib/http';
import { connectedCatalogProviders, loadToolSelection, saveToolSelection } from '@/lib/assistants/tool-catalog';
import { standardToolSelection, toolSelectionSchema } from '@/lib/mcp/tool-selection';

const inputSchema = z.object({
  organization_id: z.string().uuid(),
  name: z.string().min(1).max(120),
  scopes: z.array(z.enum(['tools:read', 'tools:write'])).min(1),
  selection: toolSelectionSchema.optional(),
});

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const organizationId = parseInput(z.string().uuid().optional(), params.get('organization_id') ?? undefined);
    const view = params.get('view');
    const principal = await sessionPrincipal(organizationId);
    const canManage = ['owner', 'admin'].includes(principal.role ?? '');
    if (!canManage && view !== 'connections') throw new HttpError('Owner or admin access is required.', 403);
    const [keys, oauthGrants] = await Promise.all([
      view === 'connections' ? [] : db()<Array<{ id: string; name: string; keyPrefix: string; createdAt: Date; lastUsedAt: Date | null; scopes: string[];
        createdByName: string | null; creatorManages: boolean }>>`
        select key.id, key.name, key.key_prefix, key.created_at, key.last_used_at, key.scopes, profile.display_name as created_by_name,
          exists (select 1 from private.project_memberships access where access.organization_id = key.organization_id
            and access.user_id = key.created_by and access.role in ('owner', 'admin')) as creator_manages
        from public.api_keys key left join public.profiles profile on profile.user_id = key.created_by
        where key.organization_id = ${principal.organizationId} and key.revoked_at is null
        order by key.created_at desc
      `,
      view === 'keys' ? [] : listAssistantGrants(principal.organizationId, principal.userId, !canManage),
    ]);
    const selectedKeys = await Promise.all(keys.map(async key => ({ ...key,
      toolSelection: await loadToolSelection({ organizationId: principal.organizationId, apiKeyId: key.id }),
    })));
    return noStoreJson({ keys: selectedKeys, oauthGrants });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const input = await readInput(request, inputSchema);
    const principal = await sessionPrincipal(input.organization_id);
    if (!['owner', 'admin'].includes(principal.role ?? '')) throw new HttpError('Owner or admin access is required.', 403);
    if (input.scopes.includes('tools:write') && !principal.scopes.includes('tools:write')) await refuseWithoutEditingSeat(principal);
    const selection = input.selection ?? standardToolSelection({ profile: 'standard', providers: null },
      (await connectedCatalogProviders([principal.organizationId]))[principal.organizationId]);
    const created = await createApiKey({
      organizationId: principal.organizationId,
      userId: principal.userId!,
      name: input.name,
      scopes: input.scopes,
    });
    try {
      await saveToolSelection({ ...principal, apiKeyId: created.id }, selection);
    } catch (error) {
      await revokeApiKey(principal, created.id);
      throw error;
    }
    return noStoreJson(created, 201);
  } catch (error) {
    return apiError(error);
  }
}
