import { randomBytes } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { encryptSecret } from '@/lib/crypto';
import { env } from '@/lib/env';
import { authorize, installShop } from '@adport/integrations/commerce';

export async function GET(request: NextRequest) {
  const { SHOPIFY_CLIENT_ID: client, SHOPIFY_CLIENT_SECRET: secret, ADPORT_CLOUD_BASE_URL } = env();
  if (!client || !secret) return new Response(null, { status: 503 });
  try {
    const shop = installShop(request.nextUrl.searchParams, secret);
    const callback = new URL('/api/compare/shopify', ADPORT_CLOUD_BASE_URL).href;
    const state = 'install-' + randomBytes(32).toString('base64url');
    const response = NextResponse.redirect(
      authorize({ app: 'shopify', shop, client, secret, callback }, state),
      303,
    );
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('Cache-Control', 'no-store');
    const key = '__Host-compare-shopify-install';
    response.cookies.set(key, encryptSecret({ shop, state, until: Date.now() + 600000 }, key), {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 600,
      path: '/',
    });
    return response;
  } catch {
    return new Response('Invalid or expired Shopify installation link.', { status: 400 });
  }
}
