import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/shopify/route';
import { encryptSecret } from '@/lib/crypto';
import { binding, shopCookie } from '@adport/integrations/shopify';
const { call, user } = vi.hoisted(() => ({
  call: vi.fn(),
  user: { userId: 'u', organizationId: 'p', role: 'owner', scopes: ['tools:read'] },
}));
vi.mock('@/lib/auth/principal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/principal')>()),
  sessionPrincipal: async () => user,
}));
vi.mock('@/lib/runtime/runtime', () => ({
  createTenantRuntime: async () => ({ registry: { call }, ctx: {} }),
}));
vi.mock('@/lib/assistants/tool-catalog', () => ({ loadToolSelection: async () => ({}) }));
const shop = 'demo.myshopify.com';
function send(
  extra: Record<string, unknown> = {},
  until = Date.now() + 60000,
  origin = new URL(process.env.ADPORT_CLOUD_BASE_URL!).origin,
) {
  const request = new NextRequest('https://app.adport.test/api/shopify', {
    method: 'POST',
    headers: { origin },
    body: JSON.stringify({
      project: 'p',
      shop,
      provider: 'google',
      account: 'a',
      action: 'pause',
      ad: 'ad1',
      group: 'g',
      ...extra,
    }),
  });
  request.cookies.set(shopCookie, encryptSecret({ shop, token: 'sample', until }, binding('u', 'p')));
  return POST(request);
}
beforeEach(() => {
  call.mockReset();
  user.scopes = ['tools:read', 'tools:write'];
});
it('rejects mismatched projects, shops, origins, expired cookies and read-only writes', async () => {
  expect((await send({ project: 'other' })).status).toBe(403);
  expect((await send({ shop: 'other.myshopify.com' })).status).toBe(401);
  expect((await send({}, 0)).status).toBe(401);
  expect((await send({}, Date.now() + 10000, 'https://other.example')).status).toBe(403);
  user.scopes = ['tools:read'];
  expect((await send()).status).toBe(403);
  expect(call).not.toHaveBeenCalled();
});
it('allows only a pause and forwards the approval token on confirmation', async () => {
  call.mockResolvedValueOnce({ pending_operation_id: 'review' }).mockResolvedValueOnce({ applied: true });
  const args = { provider: 'google', account_id: 'a', ad_id: 'ad1', ad_group_id: 'g', status: 'paused' };
  expect((await send({ status: 'active' })).status).toBe(200);
  expect(call).toHaveBeenNthCalledWith(1, 'ad_set_status', args, {});
  expect((await send({ pending: 'review' })).status).toBe(200);
  expect(call).toHaveBeenNthCalledWith(2, 'ad_set_status', { ...args, pending_operation_id: 'review' }, {});
});
it('rechecks product availability on confirmation before forwarding an approved creation', async () => {
  const product = {
    handle: 'bag',
    title: 'Bag',
    status: 'ACTIVE',
    onlineStoreUrl: 'https://demo.myshopify.com/products/bag',
    variants: { nodes: [{ id: '1', availableForSale: true }], pageInfo: { hasNextPage: false } },
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: { productByIdentifier: product } }))
    .mockResolvedValueOnce(Response.json({ data: { productByIdentifier: null } }));
  vi.stubGlobal('fetch', fetcher);
  try {
    const input = { action: 'campaign', handle: 'bag', budget: '25' };
    call.mockResolvedValueOnce({ pending_operation_id: 'review' });
    expect((await send(input)).status).toBe(200);
    expect(call).toHaveBeenCalledWith(
      'google_create_campaign',
      expect.objectContaining({ status: 'PAUSED', daily_budget_micros: 25000000 }),
      {},
    );
    expect((await send({ ...input, pending: 'review' })).status).toBe(409);
    expect(call).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
