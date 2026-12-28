import { apiPrincipal, requireScope } from '@/lib/auth/principal';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { noStoreJson, toolError } from '@/lib/http';
import { principalToolSelection } from '@/lib/assistants/tool-catalog';

export async function POST(request: Request, { params }: { params: Promise<{ tool: string }> }) {
  try {
    const principal = await apiPrincipal(request);
    const catalog = await principalToolSelection(principal);
    const runtime = await createTenantRuntime(principal, { surface: 'api', catalog });
    const { tool } = await params;
    const definition = runtime.registry.get(tool);
    requireScope(principal, definition.annotations.readOnly ? 'tools:read' : 'tools:write');
    const input = await request.json();
    return noStoreJson(await runtime.registry.call(tool, input, runtime.ctx));
  } catch (error) {
    return toolError(error);
  }
}
