import 'server-only';
import { listMcpOAuthGrants } from '../mcp/oauth-repository';
import { CLOUD_PROVIDERS } from '../types';

// Only expose the viewer's own selections. A grant cannot tell us what a client has cached.
export async function assistantAccess(projectId: string, userId: string) {
  try {
    const grants = (await listMcpOAuthGrants(projectId, userId))
      .filter(grant => grant.userId === userId && grant.status === 'active' && grant.scopes.includes('tools:read'));
    return Object.fromEntries(CLOUD_PROVIDERS.map(id => [id, grants.filter(({ toolSelection }) =>
      toolSelection.providers === null || toolSelection.providers.includes(id)).length]));
  } catch {
    // An assistant lookup failure must not block recovery of the platform connection.
    return undefined;
  }
}
