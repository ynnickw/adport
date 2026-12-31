import { NextRequest, NextResponse } from 'next/server';
import { expect, it, vi } from 'vitest';
import { POST } from '@/app/api/compare/[app]/route';
import { decryptSecret } from '@/lib/crypto';
import { env } from '@/lib/env';

vi.mock('@/lib/auth/principal', () => ({
  sessionPrincipal: async () => ({ userId: 'user', organizationId: 'project', role: 'owner' }),
  requireScope: vi.fn(),
}));

it('requires an explicit merchant agreement for each Shopify grant, including sample spend', async () => {
  vi.stubEnv('SHOPIFY_CLIENT_ID', 'client');
  vi.stubEnv('SHOPIFY_CLIENT_SECRET', 'secret');
  const origin = new URL(env().ADPORT_CLOUD_BASE_URL).origin;
  const submit = (acceptance?: string) => {
    const body = new URLSearchParams({ project: 'project', shop: 'sample.myshopify.com', sample: 'on' });
    if (acceptance) body.set('shopify_privacy', acceptance);
    return POST(new NextRequest(origin + '/api/compare/shopify', { method: 'POST', headers: { origin }, body }),
      { params: Promise.resolve({ app: 'shopify' }) });
  };
  for (const value of [undefined, 'false']) {
    const rejected = await submit(value);
    expect(rejected.status).toBe(400);
    expect(rejected.headers.has('set-cookie')).toBe(false);
    expect(await rejected.text()).toContain('privacy terms');
  }
  const accepted = await submit('accepted');
  expect(accepted.status).toBe(200);
  if (!(accepted instanceof NextResponse)) throw Error('Missing grant');
  const key = '__Host-compare-shopify';
  expect(decryptSecret(accepted.cookies.get(key)!.value, key)).toMatchObject({
    shopifyPrivacyAccepted: true, shop: 'sample.myshopify.com', sample: true,
  });
  expect((await submit()).status).toBe(400);
  vi.unstubAllEnvs();
});
