import 'server-only';
import { env } from '@/lib/env';
import { renderEmail } from '@/lib/email/layout';

export async function alertBillingFailure(kind: 'webhook' | 'reconciliation') {
  const { RESEND_API_KEY, SUPPORT_NOTIFICATION_EMAIL } = env();
  if (!RESEND_API_KEY || !SUPPORT_NOTIFICATION_EMAIL) return;
  // A retry storm must not flood support. Keep the payload constant within each time bucket.
  const subject = 'Adport billing ' + kind + ' failed';
  const text = 'Check the production logs and Stripe event deliveries. Confirm the current subscription and account limits before retrying.';
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(3000),
      headers: { authorization: 'Bearer ' + RESEND_API_KEY, 'content-type': 'application/json',
        'idempotency-key': 'billing-' + kind + '-' + Math.floor(Date.now() / 3600000) },
      body: JSON.stringify({
        from: 'Adport Support <onboarding@resend.dev>', to: [SUPPORT_NOTIFICATION_EMAIL],
        subject, text, html: renderEmail({ preheader: subject, heading: subject, body: text }),
      }),
    });
    if (!response.ok) console.error('Billing alert rejected', response.status);
  } catch { console.error('Billing alert delivery failed'); }
}
