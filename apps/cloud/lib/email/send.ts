import 'server-only';
import { SESv2Client, SESv2ServiceException, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { db } from '@/lib/db';
import { env } from '@/lib/env';

const TIMEOUT_MS = 10_000;

export interface InlineImage { id: string; data: Uint8Array }
export interface OutgoingEmail { images?: InlineImage[]; to: string; subject: string; html: string; text: string; replyTo?: string; unsubscribeUrl?: string }
export type EmailResult = { status: 'sent'; id: string | null } | { status: 'retry' | 'rejected'; detail: string };

let client: { key: string; ses: SESv2Client } | undefined;

/** The credentials have their own names because hosts that run on AWS can set the AWS_ ones themselves. */
function ses(): { ses: SESv2Client; from: string } | undefined {
  const { SES_REGION: region, SES_ACCESS_KEY_ID: accessKeyId, SES_SECRET_ACCESS_KEY: secretAccessKey, EMAIL_FROM: from } = env();
  if (!region || !accessKeyId || !secretAccessKey || !from) return undefined;
  const key = JSON.stringify([region, accessKeyId, secretAccessKey]);
  // One attempt: callers decide about retries, because SES cannot recognize a repeated request.
  if (client?.key !== key) client = { key, ses: new SESv2Client({ region, credentials: { accessKeyId, secretAccessKey }, maxAttempts: 1 }) };
  return { ses: client.ses, from };
}

export const emailReady = (): boolean => Boolean(ses());

function failure(error: unknown): EmailResult {
  if (!(error instanceof SESv2ServiceException)) return { status: 'retry', detail: 'The email service could not be reached.' };
  const detail = `Amazon SES refused the email (${error.name}).`;
  // Only a fault of this message is final. Limits, permissions and an unverified sender can be fixed.
  const final = error.name === 'BadRequestException' || (error.name === 'MessageRejected' && !/not verified/i.test(error.message));
  return { status: final ? 'rejected' : 'retry', detail };
}

export async function sendEmail(input: OutgoingEmail): Promise<EmailResult> {
  const sender = ses();
  if (!sender) return { status: 'retry', detail: 'The email sender is not configured.' };
  const utf8 = (Data: string) => ({ Data, Charset: 'UTF-8' });
  try {
    const { MessageId } = await sender.ses.send(new SendEmailCommand({
      FromEmailAddress: sender.from, Destination: { ToAddresses: [input.to] }, ...(input.replyTo ? { ReplyToAddresses: [input.replyTo] } : {}),
      Content: { Simple: {
        Subject: utf8(input.subject), Body: { Html: utf8(input.html), Text: utf8(input.text) },
        ...(input.images?.length ? { Attachments: input.images.map(({ id, data }) => ({
          ContentId: id, ContentType: 'image/png', FileName: id.split('@')[0] + '.png', RawContent: data,
          ContentDisposition: 'INLINE' as const, ContentTransferEncoding: 'BASE64' as const,
        })) } : {}),
        ...(input.unsubscribeUrl ? { Headers: [
          { Name: 'List-Unsubscribe', Value: `<${input.unsubscribeUrl}>` }, { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
        ] } : {}),
      } },
    }), { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
    return { status: 'sent', id: MessageId ?? null };
  } catch (error) { return failure(error); }
}

const sentWithoutDatabase = new Set<string>();

/** Send an operator notice once per key. If the database is down, the notice matters more than a duplicate. */
export async function sendNoticeOnce(key: string, input: OutgoingEmail): Promise<EmailResult | { status: 'duplicate' }> {
  let stored = true;
  try {
    const rows = await db()`insert into private.email_notices (key) values (${key}) on conflict (key) do nothing returning key`;
    if (!rows.length) return { status: 'duplicate' };
  } catch {
    stored = false;
    if (sentWithoutDatabase.has(key)) return { status: 'duplicate' };
    sentWithoutDatabase.add(key);
  }
  const result = await sendEmail(input);
  if (result.status !== 'sent') {
    if (stored) await db()`delete from private.email_notices where key = ${key}`.catch(() => {});
    else sentWithoutDatabase.delete(key);
  }
  return result;
}
