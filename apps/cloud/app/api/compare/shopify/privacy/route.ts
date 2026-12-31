import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '@/lib/env';

export async function POST(request: Request) {
  const secret = env().SHOPIFY_CLIENT_SECRET;
  const signature = request.headers.get('x-shopify-hmac-sha256');
  if (!secret || !signature) return new Response(null, { status: 401 });
  const mac = createHmac('sha256', secret).update(Buffer.from(await request.arrayBuffer())).digest();
  const signed = Buffer.from(signature, 'base64');
  if (signed.length !== mac.length || !timingSafeEqual(mac, signed)) return new Response(null, { status: 401 });
  const topic = request.headers.get('x-shopify-topic') ?? '';
  if (!['customers/data_request', 'customers/redact', 'shop/redact'].includes(topic)) {
    return new Response(null, { status: 400 });
  }
  // The store token lives only in a short-lived encrypted browser cookie. No orders are requested.
  return new Response(null, { status: 200 });
}
