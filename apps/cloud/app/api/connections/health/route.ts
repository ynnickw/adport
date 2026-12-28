import { CLOUD_PROVIDERS } from '@/lib/types';
import { z } from 'zod';
import { sessionPrincipal, requireScope } from '@/lib/auth/principal';
import { rememberReads, type ReadObservation } from '@/lib/connections/read-health';
import { checkConnections } from '@/lib/connections/health';
import { HttpError, isSameOrigin, logFailure, noStoreJson } from '@/lib/http';
import { enforceRateLimit } from '@/lib/repository';
import { createTenantRuntime } from '@/lib/runtime/runtime';

const input = z.object({ organization_id: z.string().uuid(), category: z.enum(['advertising', 'analytics']), provider: z.enum(CLOUD_PROVIDERS).optional() });

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return noStoreJson({}, 403);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return noStoreJson({}, 400);
  const { organization_id, category, provider } = parsed.data;
  try {
    const principal = await sessionPrincipal(organization_id);
    requireScope(principal, 'tools:read');
    if (!await enforceRateLimit(`connection-health:${principal.organizationId}:${category}`, 6)) return noStoreJson({}, 429);
    const started = new Date();
    const runtime = await createTenantRuntime({ ...principal, scopes: ['tools:read'] }, { surface: 'dashboard' });
    const observations: ReadObservation[] = [];
    const checks = await checkConnections(runtime, category, provider, observations);
    if (runtime?.dataSource !== 'synthetic') rememberReads(principal.organizationId, started, observations);
    return noStoreJson(checks);
  } catch (error) {
    logFailure('connection_health', error);
    return noStoreJson({}, error instanceof HttpError ? error.status : 503);
  }
}
