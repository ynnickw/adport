import 'server-only';
import { env } from '@/lib/env';

/** Resend's shared test sender only reaches the owner of the Resend account. */
const TEST_SENDER = 'Adport Support <onboarding@resend.dev>';

export function internalEmailSender(): string {
  return env().EMAIL_FROM ?? TEST_SENDER;
}

/** Customer mail needs a sender on a domain we verified. */
export function customerEmailReady(): boolean {
  const { RESEND_API_KEY, EMAIL_FROM } = env();
  return Boolean(RESEND_API_KEY && EMAIL_FROM && !/@resend\.dev>?$/i.test(EMAIL_FROM));
}

export type EmailResult = { status: 'sent'; id: string | null } | { status: 'retry'; detail: string; retryAfterMs?: number } | { status: 'rejected'; detail: string };

export async function sendCustomerEmail(input: {
  to: string; subject: string; html: string; text: string; idempotencyKey: string; unsubscribeUrl?: string;
}): Promise<EmailResult> {
  const { RESEND_API_KEY, EMAIL_FROM } = env();
  if (!customerEmailReady()) return { status: 'retry', detail: 'The email sender is not configured.' };
  let response: Response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(10_000),
      headers: { authorization: 'Bearer ' + RESEND_API_KEY, 'content-type': 'application/json', 'idempotency-key': input.idempotencyKey },
      body: JSON.stringify({
        from: EMAIL_FROM, to: [input.to], subject: input.subject, html: input.html, text: input.text,
        ...(input.unsubscribeUrl ? { headers: {
          'List-Unsubscribe': `<${input.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        } } : {}),
      }),
    });
  } catch { return { status: 'retry', detail: 'The email service could not be reached.' }; }
  const body = await response.json().catch(() => null) as { id?: string } | null;
  if (response.ok) return { status: 'sent', id: body?.id ?? null };
  const detail = `The email service returned HTTP ${response.status}.`;
  if (response.status === 429 || response.status >= 500) {
    const seconds = Number(response.headers.get('retry-after'));
    return { status: 'retry', detail, ...(seconds > 0 ? { retryAfterMs: seconds * 1000 } : {}) };
  }
  // 401/403 is our key or domain, not this message. It can succeed once fixed.
  return response.status === 401 || response.status === 403 ? { status: 'retry', detail } : { status: 'rejected', detail };
}
