import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { createApiKey, revokeApiKey } from '@/lib/repository';
import { listAssistantGrants } from '@/lib/assistants/assistant-tool-catalog';
import { db } from '@/lib/db';
import { apiError, noStoreJson } from '@/lib/http';
import { connectedCatalogProviders, loadToolSelection, saveToolSelection } from '@/lib/assistants/tool-catalog';
import { toolSelectionSchema } from '@/lib/mcp/tool-selection';

const inputSchema = z.object({
  organization_id: z.string().uuid(),
  name: z.string().min(1).max(120),
  scopes: z.array(z.enum(['tools:read', 'tools:write'])).min(1),
  selection: toolSelectionSchema.optional(),
});

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const organizationId = params.get('organization_id') ?? undefined;
    const view = params.get('view');
    const principal = await sessionPrincipal(organizationId);
    if (!['owner', 'admin'].includes(principal.role ?? '')) throw new Error('Owner or admin access is required.');
    const [keys, oauthGrants] = await Promise.all([
      view === 'connections' ? [] : db()<Array<{ id: string; name: string; keyPrefix: string; createdAt: Date; lastUsedAt: Date | null; scopes: string[] }>>`
        select id, name, key_prefix, created_at, last_used_at, scopes
        from public.api_keys
        where organization_id = ${principal.organizationId} and revoked_at is null
        order by created_at desc
      `,
      view === 'keys' ? [] : listAssistantGrants(principal.organizationId, principal.userId),
    ]);
    const selectedKeys = await Promise.all(keys.map(async key => ({ ...key,
      toolSelection: await loadToolSelection({ organizationId: principal.organizationId, apiKeyId: key.id }),
    })));
    return noStoreJson({ keys: selectedKeys, oauthGrants });
  } catch (error) {
    return apiError(error, 403);
  }
}

export async function POST(request: Request) {
  try {
    const input = inputSchema.parse(await request.json());
    const principal = await sessionPrincipal(input.organization_id);
    if (!['owner', 'admin'].includes(principal.role ?? '')) throw new Error('Owner or admin access is required.');
    const scopes = input.scopes.filter((scope) => principal.scopes.includes(scope));
    if (!scopes.length) throw new Error('Your current plan does not grant any of the requested API-key scopes.');
    const selection = input.selection ?? {
      profile: 'standard' as const,
      providers: (await connectedCatalogProviders([principal.organizationId]))[principal.organizationId] ?? [],
    };
    const created = await createApiKey({
      organizationId: principal.organizationId,
      userId: principal.userId!,
      name: input.name,
      scopes,
    });
    try {
      await saveToolSelection({ ...principal, apiKeyId: created.id }, selection);
    } catch (error) {
      await revokeApiKey(principal, created.id);
      throw error;
    }
    return noStoreJson(created, 201);
  } catch (error) {
    return apiError(error, 403);
  }
}
