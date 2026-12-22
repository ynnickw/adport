import 'server-only';
import { db } from '@/lib/db';
import { escapeEmailHtml, renderEmail } from '@/lib/email/layout';
import { internalEmailSender } from '@/lib/email/send';
import { env } from '@/lib/env';
import type { TenantPrincipal } from '../types';

export type FeedbackKind = 'support' | 'feedback' | 'bug';

export interface FeedbackMessage {
  id: string;
  kind: FeedbackKind;
  subject: string;
  message: string;
  pagePath: string | null;
  createdAt: Date;
}

export async function createFeedbackMessage(input: {
  principal: TenantPrincipal;
  kind: FeedbackKind;
  subject: string;
  message: string;
  pagePath?: string;
}): Promise<FeedbackMessage> {
  if (!input.principal.userId) throw new Error('Authentication required.');
  const recent = await db()<Array<{ count: number }>>`
    select count(*)::int as count from public.feedback
    where created_by = ${input.principal.userId} and created_at > now() - interval '10 minutes'
  `;
  if ((recent[0]?.count ?? 0) >= 5) throw new Error('Please wait a few minutes before sending another message.');
  const rows = await db()<FeedbackMessage[]>`
    insert into public.feedback (organization_id, created_by, kind, subject, message, page_path)
    values (${input.principal.organizationId}, ${input.principal.userId}, ${input.kind}, ${input.subject}, ${input.message}, ${input.pagePath ?? null})
    returning id, kind, subject, message, page_path, created_at
  `;
  return rows[0]!;
}

export async function setFeedbackNotification(
  id: string,
  input: { status: 'sent'; resendEmailId: string | null } | { status: 'failed'; error: string },
): Promise<void> {
  if (input.status === 'sent') {
    await db()`update public.feedback set notification_status = 'sent', resend_email_id = ${input.resendEmailId}, notification_error = null where id = ${id}`;
  } else {
    await db()`update public.feedback set notification_status = 'failed', notification_error = ${input.error.slice(0, 500)} where id = ${id}`;
  }
}

const feedbackLabels = { support: 'Support request', feedback: 'Feedback', bug: 'Bug report' };

function supportEmail(source: string, kind: FeedbackKind, heading: string, message: string, details: string[]) {
  const preheader = `${feedbackLabels[kind]} from the Adport ${source}.`;
  return {
    html: renderEmail({
      preheader,
      heading: escapeEmailHtml(heading),
      body: escapeEmailHtml(message).replace(/\r\n?|\n/g, '<br>'),
      detail: [preheader, ...details].map(escapeEmailHtml).join('<br>'),
    }),
    text: [heading, message, [preheader, ...details].join('\n')].join('\n\n'),
  };
}

export async function notifyWebsiteSupportMessage(input: {
  email: string;
  kind: FeedbackKind;
  message: string;
  pagePath?: string;
}): Promise<void> {
  const value = env();
  if (!value.RESEND_API_KEY || !value.SUPPORT_NOTIFICATION_EMAIL) throw new Error('Support email notifications are not configured.');
  const subject = input.message.replace(/\s+/g, ' ').slice(0, 160);
  const details = [`Reply to: ${input.email}`];
  if (input.pagePath) details.push(`Page: ${input.pagePath}`);
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${value.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: internalEmailSender(),
      to: [value.SUPPORT_NOTIFICATION_EMAIL],
      reply_to: input.email,
      subject: `[Adport website ${input.kind}] ${subject}`,
      ...supportEmail('website', input.kind, feedbackLabels[input.kind], input.message, details),
    }),
    cache: 'no-store',
  });
  await response.json().catch(() => null);
  if (!response.ok) throw new Error('Support email delivery failed.');
}

export async function notifySupportMessage(input: {
  feedback: FeedbackMessage;
  organizationName: string;
  senderName: string;
  senderEmail: string;
}): Promise<string | null> {
  const value = env();
  if (!value.RESEND_API_KEY || !value.SUPPORT_NOTIFICATION_EMAIL) throw new Error('Support email notifications are not configured.');
  const details = [`From: ${input.senderName} (${input.senderEmail})`, `Workspace: ${input.organizationName}`];
  if (input.feedback.pagePath) details.push(`Page: ${input.feedback.pagePath}`);
  details.push(`Feedback ID: ${input.feedback.id}`);
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${value.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: internalEmailSender(),
      to: [value.SUPPORT_NOTIFICATION_EMAIL],
      reply_to: input.senderEmail,
      subject: `[Adport ${input.feedback.kind}] ${input.feedback.subject}`,
      ...supportEmail('dashboard', input.feedback.kind, input.feedback.subject, input.feedback.message, details),
    }),
    cache: 'no-store',
  });
  const body = await response.json().catch(() => ({})) as { id?: string; message?: string; error?: { message?: string } };
  if (!response.ok) throw new Error(body.message ?? body.error?.message ?? `Resend returned HTTP ${response.status}.`);
  return body.id ?? null;
}
