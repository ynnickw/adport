import { apiPrincipal, requireScope } from '@/lib/auth/principal';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { principalToolSelection } from '@/lib/assistants/tool-catalog';
import { noStoreJson, toolError } from '@/lib/http';

export async function GET(request: Request) {
  try {
    const principal = await apiPrincipal(request);
    requireScope(principal, 'tools:read');
    const catalog = await principalToolSelection(principal);
    const runtime = await createTenantRuntime(principal, { surface: 'api', catalog });
    return noStoreJson(await runtime.registry.call('accounts_list', {}, runtime.ctx));
  } catch (error) {
    return toolError(error);
  }
}
