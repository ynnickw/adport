import 'server-only';
import { db } from '@/lib/db';
import { escapeEmailHtml, renderEmail } from '@/lib/email/layout';
import { emailReady, sendEmail } from '@/lib/email/send';
import { env } from '@/lib/env';
import { HttpError } from '@/lib/http';
import type { TenantPrincipal } from '../types';

type FeedbackKind = 'support' | 'feedback' | 'bug';

interface FeedbackMessage {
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
  if (!input.principal.userId) throw new HttpError('Authentication required.', 401);
  const recent = await db()<Array<{ count: number }>>`
    select count(*)::int as count from public.feedback
    where created_by = ${input.principal.userId} and created_at > now() - interval '10 minutes'
  `;
  if ((recent[0]?.count ?? 0) >= 5) throw new HttpError('Please wait a few minutes before sending another message.', 429);
  const rows = await db()<FeedbackMessage[]>`
    insert into public.feedback (organization_id, created_by, kind, subject, message, page_path)
    values (${input.principal.organizationId}, ${input.principal.userId}, ${input.kind}, ${input.subject}, ${input.message}, ${input.pagePath ?? null})
    returning id, kind, subject, message, page_path, created_at
  `;
  return rows[0]!;
}

async function setFeedbackNotification(
  id: string,
  input: { status: 'sent'; messageId: string | null } | { status: 'failed'; error: string },
): Promise<void> {
  if (input.status === 'sent') {
    await db()`update public.feedback set notification_status = 'sent', resend_email_id = ${input.messageId}, notification_error = null where id = ${id}`; // Holds the SES message ID; the column keeps its old name.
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
  if (!emailReady() || !value.SUPPORT_NOTIFICATION_EMAIL) throw new Error('Support email notifications are not configured.');
  const subject = input.message.replace(/\s+/g, ' ').slice(0, 160);
  const details = [`Reply to: ${input.email}`];
  if (input.pagePath) details.push(`Page: ${input.pagePath}`);
  const result = await sendEmail({
    to: value.SUPPORT_NOTIFICATION_EMAIL, replyTo: input.email, subject: `[Adport website ${input.kind}] ${subject}`,
    ...supportEmail('website', input.kind, feedbackLabels[input.kind], input.message, details),
  });
  if (result.status !== 'sent') throw new Error('Support email delivery failed.');
}

export async function notifySupportMessage(input: {
  feedback: FeedbackMessage;
  organizationName: string;
  senderName: string;
  senderEmail: string;
}): Promise<string | null> {
  const value = env();
  if (!emailReady() || !value.SUPPORT_NOTIFICATION_EMAIL) throw new Error('Support email notifications are not configured.');
  const details = [`From: ${input.senderName} (${input.senderEmail})`, `Workspace: ${input.organizationName}`];
  if (input.feedback.pagePath) details.push(`Page: ${input.feedback.pagePath}`);
  details.push(`Feedback ID: ${input.feedback.id}`);
  const result = await sendEmail({
    to: value.SUPPORT_NOTIFICATION_EMAIL, replyTo: input.senderEmail, subject: `[Adport ${input.feedback.kind}] ${input.feedback.subject}`,
    ...supportEmail('dashboard', input.feedback.kind, input.feedback.subject, input.feedback.message, details),
  });
  if (result.status !== 'sent') throw new Error(result.detail);
  return result.id;
}

/** Sends a stored message to the support inbox and records the result. The hourly job tries a failed one again. */
export async function deliverSupportMessage(input: Parameters<typeof notifySupportMessage>[0]): Promise<boolean> {
  const id = input.feedback.id;
  try {
    await setFeedbackNotification(id, { status: 'sent', messageId: await notifySupportMessage(input) });
    return true;
  } catch (error) {
    await setFeedbackNotification(id, { status: 'failed', error: error instanceof Error ? error.message : 'Notification failed.' });
    console.error(JSON.stringify({ level: 'error', message: 'Support notification failed', feedbackId: id }));
    return false;
  }
}

/** Sends recent messages whose email failed or was cut off, the longest untried first. */
export async function retrySupportMessages(): Promise<void> {
  if (!emailReady() || !env().SUPPORT_NOTIFICATION_EMAIL) return;
  const waiting = await db()<Array<FeedbackMessage & { organizationName: string; senderName: string; senderEmail: string }>>`
    select item.id, item.kind, item.subject, item.message, item.page_path, item.created_at,
      project.name as organization_name, sender.display_name as sender_name, private.user_email(item.created_by) as sender_email
    from public.feedback item
    join public.organizations project on project.id = item.organization_id
    join public.profiles sender on sender.user_id = item.created_by
    where item.notification_status <> 'sent' and item.updated_at < now() - interval '10 minutes'
      and item.created_at > now() - interval '7 days'
    order by item.updated_at limit 5`;
  await Promise.all(waiting.map(({ organizationName, senderName, senderEmail, ...feedback }) =>
    deliverSupportMessage({ feedback, organizationName, senderName, senderEmail })));
}
