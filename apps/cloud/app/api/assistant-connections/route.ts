import { z } from 'zod';
import { sessionPrincipal } from '@/lib/auth/principal';
import { disconnectMcpOAuthGrant } from '@/lib/mcp/oauth-repository';
import { apiError, noStoreJson } from '@/lib/http';

const inputSchema = z.object({
  organization_id: z.string().uuid(),
  connection: z.object({
    client_id: z.string().min(1), user_id: z.string().uuid(), resource: z.string().url(),
    organization_group_id: z.string().uuid().nullable(), organization_grant_id: z.string().uuid().nullable(),
  }),
});

export async function DELETE(request: Request) {
  try {
    const { organization_id, connection } = inputSchema.parse(await request.json());
    await disconnectMcpOAuthGrant(await sessionPrincipal(organization_id), {
      clientId: connection.client_id, userId: connection.user_id, resource: connection.resource,
      organizationGroupId: connection.organization_group_id, organizationGrantId: connection.organization_grant_id,
    });
    return noStoreJson({ disconnected: true });
  } catch (error) { return apiError(error, error instanceof z.ZodError ? 400 : undefined); }
}
