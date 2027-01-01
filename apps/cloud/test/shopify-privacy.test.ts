import { NextRequest, NextResponse } from 'next/server';
import { expect, it, vi } from 'vitest';
import { POST } from '@/app/api/compare/[app]/route';
import { launchCookie } from '@adport/integrations/commerce';
import { encryptSecret, decryptSecret } from '@/lib/crypto';
import { env } from '@/lib/env';

vi.mock('@/lib/auth/principal', () => ({
  sessionPrincipal: async () => ({ userId: 'user', organizationId: 'project', role: 'owner' }),
  requireScope: vi.fn(),
}));

it('never requests orders, even from a stale order comparison form', async () => {
  vi.stubEnv('SHOPIFY_CLIENT_ID', 'client');
  vi.stubEnv('SHOPIFY_CLIENT_SECRET', 'secret');
  const origin = new URL(env().ADPORT_CLOUD_BASE_URL).origin;
  const until = Date.now() + 60000;
  const handoff = encryptSecret({ shop: 'sample.myshopify.com', until }, launchCookie);
  const submit = (data: Record<string, string>, cookie = '') =>
    POST(
      new NextRequest(origin + '/api/compare/shopify', {
        method: 'POST',
        headers: { origin, cookie: launchCookie + '=' + cookie },
        body: new URLSearchParams({ project: 'project', ...data }),
      }),
      { params: Promise.resolve({ app: 'shopify' }) },
    );
  expect((await submit({ shop: 'sample.myshopify.com', shopify_privacy: 'accepted' })).status).toBe(400);
  expect((await submit({ launch: String(until) })).status).toBe(400);
  expect((await submit({ launch: '123' }, handoff)).status).toBe(400);
  expect((await submit({ launch: String(until), shop: 'other.myshopify.com' }, handoff)).status).toBe(400);
  const accepted = await submit({ launch: String(until) }, handoff);
  if (!(accepted instanceof NextResponse)) throw Error('Missing grant');
  const key = '__Host-compare-shopify';
  expect(decryptSecret(accepted.cookies.get(key)!.value, key)).toMatchObject({
    catalog: true,
    shop: 'sample.myshopify.com',
  });
  const html = await accepted.text();
  expect(html).toContain('read_products%2Cread_discounts');
  expect(html).not.toContain('read_orders');
  vi.unstubAllEnvs();
});
