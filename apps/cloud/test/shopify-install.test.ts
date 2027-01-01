import { createHmac } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GET as install } from '@/app/api/compare/shopify/install/route';
import { GET as callback } from '@/app/api/compare/[app]/route';
import { decryptSecret } from '@/lib/crypto';
import { installShop, launchCookie } from '@adport/integrations/commerce';

const shop = 'sample.myshopify.com';
const timestamp = String(Math.floor(Date.now() / 1000));
const secret = 'shopify-test-secret';
function signed(values: Record<string, string>) {
  const params = new URLSearchParams({ shop, timestamp, ...values });
  params.sort();
  params.set('hmac', createHmac('sha256', secret).update(params.toString()).digest('hex'));
  return params;
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('rejects stale, duplicated, tampered and off-domain installation parameters', () => {
  const tampered = signed({});
  tampered.set('shop', 'other.myshopify.com');
  const duplicate = signed({});
  duplicate.append('shop', shop);
  for (const q of [
    tampered,
    duplicate,
    signed({ timestamp: '1000000000' }),
    signed({ shop: 'shop.example.org' }),
  ]) {
    expect(() => installShop(q, secret)).toThrow();
  }
});

it('starts Shopify authorization before Adport sign-in and exchanges only the matching grant without reading orders', async () => {
  vi.stubEnv('SHOPIFY_CLIENT_ID', 'sample-client');
  vi.stubEnv('SHOPIFY_CLIENT_SECRET', secret);
  const fetcher = vi.fn().mockResolvedValue(Response.json({ access_token: 'sample' }));
  vi.stubGlobal('fetch', fetcher);
  const start = await install(
    new NextRequest('https://app.adport.test/compare/shopify?' + signed({ host: 'abc' })),
  );
  expect(start.status).toBe(303);
  const url = new URL(start.headers.get('location')!);
  expect(url.origin + url.pathname).toBe('https://sample.myshopify.com/admin/oauth/authorize');
  expect(url.searchParams.get('scope')).toBe('read_products,read_discounts');
  const state = url.searchParams.get('state')!;
  if (!(start instanceof NextResponse)) throw Error('Missing installation redirect');
  const cookie = start.cookies.get('__Host-compare-shopify-install')!;
  const finish = (value: string) =>
    callback(
      new NextRequest(
        url.searchParams.get('redirect_uri') + '?' + signed({ code: 'test-code', state: value }),
        { headers: { cookie: cookie.name + '=' + cookie.value } },
      ),
      { params: Promise.resolve({ app: 'shopify' }) },
    );
  expect((await finish(state + 'x')).headers.get('location')).toContain('error=1');
  expect(fetcher).not.toHaveBeenCalled();
  const done = await finish(state);
  expect(new URL(done.headers.get('location')!).pathname).toBe('/shopify');
  expect(done.headers.get('location')).not.toContain('error');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]?.[0]).toBe('https://sample.myshopify.com/admin/oauth/access_token');
  if (!(done instanceof NextResponse)) throw Error('Missing callback redirect');
  expect(done.cookies.get(cookie.name)?.value).toBe('');
  expect(decryptSecret(done.cookies.get(launchCookie)!.value, launchCookie)).toEqual({
    shop,
    until: expect.any(Number),
  });
});
