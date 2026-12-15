import { transientDatabaseCode } from '@/lib/database-errors';
import { NextResponse } from 'next/server';
import {
  EBAY_ACCOUNT_DELETION_TOPIC,
  EbayNotificationUnavailableError,
  deleteEbayUserConnections,
  ebayAccountDeletionEndpoint,
  ebayChallengeResponse,
  ebayDeletionNoticeSchema,
  ebayNotificationApp,
  verifyEbayNotification,
} from '@/lib/connections/platforms/ebay-account-deletion';
import { env } from '@/lib/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 64 * 1024;
const status = (code: number) => new NextResponse(null, { status: code, headers: { 'cache-control': 'no-store' } });

/** eBay's endpoint validation: GET ?challenge_code=... answered with the challenge hash as JSON. */
export function GET(request: Request): Response {
  const token = env().EBAY_DELETION_VERIFICATION_TOKEN;
  if (!token) return status(404);
  const codes = new URL(request.url).searchParams.getAll('challenge_code');
  if (codes.length !== 1 || !codes[0] || codes[0].length > 512) return status(400);
  // A JSON serializer, not a hand-built string, so no byte order mark precedes the body.
  return NextResponse.json({ challengeResponse: ebayChallengeResponse(codes[0], token, ebayAccountDeletionEndpoint()) },
    { headers: { 'cache-control': 'no-store' } });
}

async function readBody(request: Request): Promise<string | undefined> {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) { await reader.cancel(); return undefined; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Marketplace account deletion notices. Verified notices for sellers with an Adport eBay grant delete that grant;
 * every other verified notice (eBay sends each deletion app-wide) is acknowledged without side effects.
 * Never log the body, user identifiers or tokens.
 */
export async function POST(request: Request): Promise<Response> {
  if (!env().EBAY_DELETION_VERIFICATION_TOKEN || !ebayNotificationApp()) return status(404);
  let stage = 'body';
  try {
    const body = await readBody(request);
    if (body === undefined) return status(413);
    stage = 'verification';
    if (!await verifyEbayNotification(body, request.headers.get('x-ebay-signature'))) return status(412);
    stage = 'parse';
    const notice = ebayDeletionNoticeSchema.safeParse(JSON.parse(body));
    if (!notice.success || notice.data.metadata.topic !== EBAY_ACCOUNT_DELETION_TOPIC || !notice.data.notification.data?.userId) {
      return status(204);
    }
    const { notificationId, data } = notice.data.notification;
    stage = 'deletion';
    const removed = await deleteEbayUserConnections({ userId: data.userId!, notificationId });
    if (removed.connections || removed.pendingAuthorizations) {
      console.info(JSON.stringify({ level: 'info', message: 'eBay account deletion removed connections', ...removed }));
    }
    return status(204);
  } catch (error) {
    // Not acknowledged: eBay redelivers the notice, so a transient failure cannot drop a deletion.
    const code = transientDatabaseCode(error);
    console.error(JSON.stringify({
      level: 'error', message: 'eBay account deletion notice failed',
      stage, reason: code ?? (error instanceof EbayNotificationUnavailableError ? error.message : 'internal error'),
    }));
    return status(code || error instanceof EbayNotificationUnavailableError ? 503 : 500);
  }
}
