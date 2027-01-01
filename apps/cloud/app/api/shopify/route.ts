import { NextRequest } from 'next/server';
import { decryptSecret } from '@/lib/crypto';
import { sessionPrincipal, requireScope } from '@/lib/auth/principal';
import { loadToolSelection } from '@/lib/assistants/tool-catalog';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { fixedError, HttpError, isSameOrigin, noStoreJson, readInput } from '@/lib/http';
import { binding, schema, readStore, shopCookie, type Session } from '@adport/integrations/shopify';

export async function POST(req: NextRequest) {
  if (!isSameOrigin(req)) return new Response(null, { status: 403 });
  try {
    const input = await readInput(req, schema);
    const p = await sessionPrincipal();
    requireScope(p, 'tools:read');
    if (!p.userId || input.project !== p.organizationId || !['owner', 'admin'].includes(p.role ?? ''))
      throw new HttpError('Check the selected project and your role.', 403);
    const s = decryptSecret<Session>(
      req.cookies.get(shopCookie)?.value ?? '',
      binding(p.userId, p.organizationId),
    );
    if (s.shop !== input.shop || Date.now() >= s.until)
      throw new HttpError('Reconnect the store to continue.', 401);
    if (input.action === 'disconnect') {
      const response = noStoreJson({ ok: true });
      response.cookies.set(shopCookie, '', { maxAge: 0, path: '/', secure: true, httpOnly: true });
      return response;
    }
    const runtime = await createTenantRuntime(p, { surface: 'api', catalog: await loadToolSelection(p) });
    const result = await readStore(s, input, (name, args) => {
      if (name !== 'accounts_list' && name !== 'ads_list') throw new HttpError('Unsupported read.', 403);
      return runtime.registry.call(name, args, runtime.ctx);
    });
    return noStoreJson(result);
  } catch (e) {
    return fixedError(
      'shopify',
      e,
      'Could not complete this request. Check your store connection, account access and project policies. Refresh before retrying.',
      400,
    );
  }
}
