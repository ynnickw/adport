import 'server-only';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { verifiedUser } from '@/lib/auth/saml';
import { authenticateApiKey, enforceRateLimit, resolveMembership } from '../repository';
import { authenticateMcpOAuthAccessToken, listMcpProjects } from '../mcp/oauth-repository';
import { HttpError } from '@/lib/http';
import type { TenantPrincipal } from '../types';
import { applyPlanToPrincipal } from '../billing/plans';
import { cookies } from 'next/headers';

export const PROJECT_COOKIE = 'adport_project';

export async function sessionPrincipal(requestedOrganizationId?: string): Promise<TenantPrincipal> {
  const supabase = await createClient();
  const { data, error } = await verifiedUser(supabase);
  if (error || !data.user) throw new HttpError('Authentication required.', 401);
  const cookie = requestedOrganizationId ? undefined : z.string().uuid().safeParse((await cookies()).get(PROJECT_COOKIE)?.value).data;
  const membership = await resolveMembership(data.user.id, requestedOrganizationId ?? cookie).catch(error => {
    // The cookie can name a project that the user has left. Any other failure must not change the project.
    if (cookie && error instanceof HttpError && error.status === 403) return resolveMembership(data.user.id);
    throw error;
  });
  return applyPlanToPrincipal({
    organizationId: membership.organizationId,
    userId: data.user.id,
    role: membership.role,
    scopes: ['tools:read', 'tools:write', 'connections:manage', 'keys:manage'],
  });
}

export async function apiPrincipal(request: Request): Promise<TenantPrincipal> {
  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) throw new HttpError('Bearer access token or API key required.', 401);
  const token = authorization.slice(7).trim();
  const principal = token.startsWith('adp_')
    ? await authenticateApiKey(token)
    : await authenticateMcpOAuthAccessToken(token);
  if (!principal) throw new HttpError('Invalid or expired access token or API key.', 401);
  if (principal.oauthOrganizationGroupId) {
    const projects = await listMcpProjects(principal);
    const project = projects.find(project => project.id === principal.organizationId) ?? projects[0];
    if (!project) throw new HttpError('Project access has been revoked.', 403);
    principal.organizationId = project.id;
  }
  const entitledPrincipal = await applyPlanToPrincipal(principal);
  // Do not key limits with client-controlled forwarding headers. Edge-level IP
  // limits are separate; this durable limit follows the authenticated key.
  if (!(await enforceRateLimit(entitledPrincipal.apiKeyId ?? entitledPrincipal.oauthTokenId!))) {
    throw new HttpError('Rate limit exceeded.', 429);
  }
  return entitledPrincipal;
}

export function requireScope(principal: TenantPrincipal, scope: string): void {
  if (!principal.scopes.includes(scope)) throw new HttpError(`API key lacks required scope: ${scope}`, 403);
}
