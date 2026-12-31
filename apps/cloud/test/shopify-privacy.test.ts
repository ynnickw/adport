import { NextRequest, NextResponse } from 'next/server';
import { expect, it, vi } from 'vitest';
import { POST } from '@/app/api/compare/[app]/route';
import { decryptSecret } from '@/lib/crypto';
import { env } from '@/lib/env';

vi.mock('@/lib/auth/principal', () => ({
  sessionPrincipal: async () => ({ userId: 'user', organizationId: 'project', role: 'owner' }),
  requireScope: vi.fn(),
}));

it('never requests orders, even from a stale order comparison form', async () => {
  vi.stubEnv('SHOPIFY_CLIENT_ID', 'client');
  vi.stubEnv('SHOPIFY_CLIENT_SECRET', 'secret');
  const origin = new URL(env().ADPORT_CLOUD_BASE_URL).origin;
  const submit = (acceptance?: string) => {
    const body = new URLSearchParams({ project: 'project', shop: 'sample.myshopify.com', sample: 'on' });
    if (acceptance) body.set('shopify_privacy', acceptance);
    return POST(
      new NextRequest(origin + '/api/compare/shopify', { method: 'POST', headers: { origin }, body }),
      { params: Promise.resolve({ app: 'shopify' }) },
    );
  };
  const accepted = await submit('accepted');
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
