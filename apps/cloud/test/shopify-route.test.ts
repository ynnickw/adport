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
      action: 'load',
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
it('rejects mismatched projects, shops, origins, and expired cookies', async () => {
  expect((await send({ project: 'other' })).status).toBe(403);
  expect((await send({ shop: 'other.myshopify.com' })).status).toBe(401);
  expect((await send({}, 0)).status).toBe(401);
  expect((await send({}, Date.now() + 10000, 'https://other.example')).status).toBe(403);
  expect(call).not.toHaveBeenCalled();
});
it('rejects legacy writes even with write scope and a pending token', async () => {
  for (const action of ['pause', 'campaign']) {
    expect((await send({ action, pending: 'review', handle: 'bag', budget: '25' })).status).toBe(400);
  }
  expect(call).not.toHaveBeenCalled();
});
it('loads supported accounts with read scope only', async () => {
  user.scopes = ['tools:read'];
  call.mockResolvedValueOnce({ accounts: [{ provider: 'google', id: 'a' }], errors: [] });
  expect(await (await send()).json()).toEqual({ accounts: [{ provider: 'google', id: 'a' }], partial: false });
  expect(call).toHaveBeenCalledWith('accounts_list', { continue_on_error: true }, {});
});

it('scans enabled ads without writing or following their landing links', async () => {
  user.scopes = ['tools:read'];
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ data: { shop: { primaryDomain: { host: shop } } } }))
    .mockResolvedValueOnce(Response.json({ data: { r0: {
      status: 'ACTIVE', onlineStoreUrl: 'https://' + shop + '/products/bag',
      variants: { nodes: [{ id: '1', availableForSale: false }], pageInfo: { hasNextPage: false } },
    } } }));
  vi.stubGlobal('fetch', fetcher);
  try {
    call.mockResolvedValueOnce({
      ads: [{ id: '1' }, { id: '2' }], truncated: true,
      creatives: [{ id: '1', status: 'ENABLED', name: 'Sale', landing_urls: ['https://' + shop + '/products/bag'],
        headlines: [], descriptions: [] }, { id: '2', status: 'PAUSED' }],
    });
    const response = await send({ action: 'scan' });
    expect(await response.json()).toMatchObject({
      rows: [{ id: '1', issues: ['bag · Product sold out'] }], omitted: 1, truncated: true,
    });
    expect(call).toHaveBeenCalledExactlyOnceWith('ads_list', {
      provider: 'google', account_id: 'a', include_creatives: true, limit: 100,
    }, {});
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [url] of fetcher.mock.calls) expect(url).toMatch(/^https:\/\/demo\.myshopify\.com\/admin\/api\//);
  } finally {
    vi.unstubAllGlobals();
  }
});
