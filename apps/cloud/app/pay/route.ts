import { annualCheckout, annualReceipt } from '@/lib/billing/annual-checkout';
import { billingConfigured } from '@/lib/billing/billing';

const headers = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow' };

// Keep the bearer link out of request URLs, analytics and link previews.
export function GET() {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Adport · Annual billing</title>
<style>body{font:17px/1.5 system-ui;margin:15vh auto;max-width:32em;padding:24px;color:#252525}b{font-size:25px}span{color:#e85a20}</style>
<main><b>adport<span>.</span></b><p>Opening Stripe…</p><noscript>Enable JavaScript to continue.</noscript></main>
<script>
const key = location.hash.slice(1);
const message = document.querySelector('p');
async function openStripe() {
  const response = await fetch('/pay', {method:'POST', body:key});
  if (response.status === 410) {
    message.textContent = key.startsWith('receipt=') ? 'Invoice unavailable. Please contact yannick@adport.dev for a copy.' :
      'This payment link is unavailable or has already been used. Please contact yannick@adport.dev.';
    return;
  }
  if (!response.ok) throw new Error();
  const {url} = await response.json();
  location.replace(url);
}
openStripe().catch(() => {message.textContent = 'Unable to open Stripe. Refresh this page or contact yannick@adport.dev.'});
</script></html>`, { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
}

export async function POST(request: Request) {
  if (!billingConfigured() || Number(request.headers.get('content-length')) > 256) return new Response(null, { status: 410, headers });
  try {
    const key = await request.text();
    const receipt = key.startsWith('receipt=');
    const url = receipt ? await annualReceipt(key.slice(8)) : await annualCheckout(key);
    if (!url) return new Response(null, { status: 410, headers });
    if (new URL(url).origin !== (receipt ? 'https://invoice.stripe.com' : 'https://checkout.stripe.com')) throw new Error();
    return Response.json({ url }, { headers });
  } catch {
    console.error('Managed annual Stripe session unavailable.');
    return new Response(null, { status: 503, headers });
  }
}
