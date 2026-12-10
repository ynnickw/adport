import { apiPrincipal, requireScope } from '@/lib/auth/principal';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { apiError, noStoreJson } from '@/lib/http';
import { adWritePlanLimit } from '@/lib/billing/write-plan-limit';
import { PlanLimitError } from '@/lib/billing/plan-limit';
import { env } from '@/lib/env';
import { principalToolSelection } from '@/lib/assistants/tool-catalog';
import { capturePlanLimitReached } from '@/lib/product-analytics/plan-limit-analytics';

export async function POST(request: Request, { params }: { params: Promise<{ tool: string }> }) {
  try {
    const principal = await apiPrincipal(request);
    const catalog = await principalToolSelection(principal);
    const runtime = await createTenantRuntime(principal, { surface: 'api', catalog });
    const { tool } = await params;
    const definition = runtime.registry.get(tool);
    if (!definition.annotations.readOnly && !principal.scopes.includes('tools:write')) {
      const limit = await adWritePlanLimit(principal, env().ADPORT_CLOUD_BASE_URL);
      if (limit) {
        capturePlanLimitReached(principal, limit, 'api');
        throw new PlanLimitError(limit);
      }
    }
    requireScope(principal, definition.annotations.readOnly ? 'tools:read' : 'tools:write');
    const input = await request.json();
    return noStoreJson(await runtime.registry.call(tool, input, runtime.ctx));
  } catch (error) {
    return apiError(error);
  }
}
