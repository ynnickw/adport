import 'server-only';
import { AdportError, withProjectRouting, type ToolSelection, type AdportRuntime } from '@adport/core';
import { applyPlanToPrincipal } from '../billing/plans';
import { createTenantRuntime } from '../runtime/runtime';
import type { TenantPrincipal } from '../types';
import { listMcpProjects } from './oauth-repository';
import { ReadTimeout, withinReadDeadline } from '../read-deadline';

// Project selection happens after transport setup but before tool execution.
// Keep authorization fresh and fail closed if the selected runtime stalls.
async function projectRead<T>(read: Promise<T>) {
  try {
    return await withinReadDeadline(read, 12_000);
  } catch (error) {
    if (!(error instanceof ReadTimeout)) throw error;
    console.warn('MCP project lookup timed out');
    throw new AdportError('PROVIDER_ERROR', 'Project access took too long to load. Try again.');
  }
}

export function routeMcpProjects(runtime: AdportRuntime, principal: TenantPrincipal, catalog?: ToolSelection): AdportRuntime {
  const list = async (includeLogos = false) => (await projectRead(listMcpProjects(principal, includeLogos))).map(project => ({
    ...project, providers: catalog?.providers ? project.providers.filter(provider => catalog.providers!.some(id => id === provider)) : project.providers,
  }));
  return withProjectRouting(runtime, {
    list: () => list(),
    listForDisplay: () => list(true),
    async resolve(projectId, tool) {
      const project = (await projectRead(listMcpProjects(principal))).find(project => project.id === projectId);
      if (!project) throw new AdportError('POLICY_VIOLATION', 'This connection does not have access to that project. Use projects_list to see available projects.');
      // Do not carry a role or plan filtered scope from a different project.
      const target = await projectRead(applyPlanToPrincipal({
        ...principal, organizationId: project.id, role: undefined,
        scopes: principal.grantedScopes ?? principal.scopes,
      }));
      const scope = tool.annotations.readOnly ? 'tools:read' : 'tools:write';
      if (!target.scopes.includes(scope)) {
        throw new AdportError('POLICY_VIOLATION', 'This connection does not have permission to perform this operation in the selected project.');
      }
      return projectRead(createTenantRuntime(target, { surface: 'mcp', discoveryProjectIds: target.oauthProjectIds, ...(catalog ? { catalog } : {}) }));
    },
  });
}
