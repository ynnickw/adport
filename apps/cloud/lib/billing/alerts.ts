import 'server-only';
import { internalEmailSender } from '@/lib/email/send';
import { env } from '@/lib/env';
import { renderEmail } from '@/lib/email/layout';

export async function alertBillingFailure(kind: 'webhook' | 'reconciliation') {
  // A retry storm must not flood support. Keep the payload constant within each time bucket.
  const subject = 'Adport billing ' + kind + ' failed';
  const text = 'Check the production logs and Stripe event deliveries. Confirm the current subscription and account limits before retrying.';
  await sendAlert(subject, text, 'billing-' + kind + '-' + Math.floor(Date.now() / 3600000));
}

export async function alertVatReview(customerId: string, reason: string) {
  const text = `Review Stripe customer ${customerId} before invoicing (${reason}). Check the registered business, billing address, VAT verification and invoice wording in Stripe.`;
  await sendAlert('Adport VAT review needed', text, 'vat-' + customerId + '-' + reason.replace(/ /g, '-') + '-' + Math.floor(Date.now() / 86400000));
}

async function sendAlert(subject: string, text: string, key: string) {
  const { RESEND_API_KEY, SUPPORT_NOTIFICATION_EMAIL } = env();
  if (!RESEND_API_KEY || !SUPPORT_NOTIFICATION_EMAIL) return;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(3000),
      headers: { authorization: 'Bearer ' + RESEND_API_KEY, 'content-type': 'application/json',
        'idempotency-key': key },
      body: JSON.stringify({
        from: internalEmailSender(), to: [SUPPORT_NOTIFICATION_EMAIL],
        subject, text, html: renderEmail({ preheader: subject, heading: subject, body: text }),
      }),
    });
    if (!response.ok) console.error('Billing alert rejected', response.status);
  } catch { console.error('Billing alert delivery failed'); }
}
