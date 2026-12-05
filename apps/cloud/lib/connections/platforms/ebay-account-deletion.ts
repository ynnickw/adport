import 'server-only';
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { EBAY_HOSTS, requestEbayApplicationToken, type EbayApplication } from '@adport/provider-ebay';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { enforceRateLimit, recordAudit, removeProviderConnection } from '../../repository';

// Contract verified 2026-12 against https://developer.ebay.com/marketplace-account-deletion, the Notification API
// contract (commerce_notification_v1_oas3.json, getPublicKey) and eBay's event-notification SDKs (Java and Node.js),
// which verify `${digest}with${algorithm}` (SHA1withECDSA) over the JSON payload with the X.509 key from getPublicKey.

export const EBAY_ACCOUNT_DELETION_PATH = '/api/ebay/account-deletion';
export const EBAY_ACCOUNT_DELETION_TOPIC = 'MARKETPLACE_ACCOUNT_DELETION';
/** eBay recommends caching public keys for about an hour instead of fetching one per notification. */
const KEY_TTL_MS = 60 * 60 * 1000;
const MAX_CACHED_KEYS = 50;

/** The exact URL registered in the developer portal; the challenge hash covers it byte for byte. */
export function ebayAccountDeletionEndpoint(): string {
  return new URL(EBAY_ACCOUNT_DELETION_PATH, env().ADPORT_CLOUD_BASE_URL).href;
}

/** Hex SHA-256 of challengeCode + verificationToken + endpoint, in that order. */
export function ebayChallengeResponse(challengeCode: string, verificationToken: string, endpoint: string): string {
  return createHash('sha256').update(challengeCode).update(verificationToken).update(endpoint).digest('hex');
}

/** Stored beside eBay grants; deletion notices are matched by the same digest of the immutable user ID. */
export function ebayUserDigest(userId: string): string {
  return createHash('sha256').update(`ebay-user:${userId}`).digest('hex');
}

/** The notification keyset: client credentials only, so the endpoint works before seller OAuth is enabled. */
export function ebayNotificationApp(): Required<EbayApplication> | undefined {
  const value = env();
  if (!value.EBAY_CLIENT_ID || !value.EBAY_CLIENT_SECRET) return undefined;
  return { clientId: value.EBAY_CLIENT_ID, clientSecret: value.EBAY_CLIENT_SECRET, environment: value.EBAY_ENVIRONMENT };
}

/** Public keys or application tokens are temporarily unavailable; eBay redelivers unacknowledged notices. */
export class EbayNotificationUnavailableError extends Error {}

const signatureHeaderSchema = z.looseObject({
  kid: z.string().min(1).max(512),
  signature: z.string().min(1).max(2048).regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
const publicKeySchema = z.looseObject({ algorithm: z.string(), digest: z.string(), key: z.string().min(1).max(8192) });
const DIGESTS: Record<string, string> = { SHA1: 'sha1', SHA256: 'sha256', SHA384: 'sha384', SHA512: 'sha512' };

interface CachedKey { publicKey: KeyObject; digest: string; expiresAt: number }
const keys = new Map<string, CachedKey>();
let applicationToken: { value: string; expiresAt: number } | undefined;

export function resetEbayNotificationCacheForTests(): void {
  keys.clear();
  applicationToken = undefined;
}

function parseSignatureHeader(header: string) {
  try {
    return signatureHeaderSchema.parse(JSON.parse(Buffer.from(header, 'base64').toString('utf8')));
  } catch {
    return undefined;
  }
}

/** getPublicKey returns PEM markers around the base64 SPKI body, without the line breaks PEM parsers expect. */
function importKey(response: z.infer<typeof publicKeySchema>): CachedKey {
  const digest = DIGESTS[response.digest.replace(/-/g, '').toUpperCase()];
  if (response.algorithm.toUpperCase() !== 'ECDSA' || !digest) {
    throw new EbayNotificationUnavailableError('eBay returned an unsupported notification key algorithm.');
  }
  const body = response.key.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, '');
  const publicKey = createPublicKey({ key: Buffer.from(body, 'base64'), format: 'der', type: 'spki' });
  if (publicKey.asymmetricKeyType !== 'ec') throw new EbayNotificationUnavailableError('eBay returned a non-EC notification key.');
  return { publicKey, digest, expiresAt: Date.now() + KEY_TTL_MS };
}

async function appToken(app: Required<EbayApplication>, fetchImpl: typeof fetch): Promise<string> {
  if (applicationToken && applicationToken.expiresAt > Date.now() + 60_000) return applicationToken.value;
  try {
    const token = await requestEbayApplicationToken(app, fetchImpl);
    applicationToken = { value: token.accessToken, expiresAt: token.expiresAt };
    return token.accessToken;
  } catch {
    throw new EbayNotificationUnavailableError('Could not obtain an eBay application token.');
  }
}

/** Resolves the key for `kid`, or undefined when eBay does not know the key ID (a forged header). */
async function publicKey(kid: string, fetchImpl: typeof fetch): Promise<CachedKey | undefined> {
  const cached = keys.get(kid);
  if (cached && cached.expiresAt > Date.now()) return cached;
  const app = ebayNotificationApp();
  if (!app) throw new EbayNotificationUnavailableError('The eBay keyset is not configured.');
  // Unknown key IDs come from the open internet; bound the outbound lookups they can trigger.
  if (!await enforceRateLimit('ebay-notification:public-key', 30)) throw new EbayNotificationUnavailableError('Too many eBay public key lookups.');
  const url = new URL(`/commerce/notification/v1/public_key/${encodeURIComponent(kid)}`, EBAY_HOSTS[app.environment].api);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response: Response;
    try {
      response = await fetchImpl(url.href, {
        headers: { authorization: `Bearer ${await appToken(app, fetchImpl)}`, accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      if (error instanceof EbayNotificationUnavailableError) throw error;
      throw new EbayNotificationUnavailableError('The eBay public key request failed.');
    }
    if (response.status === 401 && attempt === 0) { applicationToken = undefined; continue; }
    // 404 (error 195001) and 400 mean the key ID is invalid.
    if (response.status === 404 || response.status === 400) return undefined;
    if (!response.ok) throw new EbayNotificationUnavailableError(`eBay getPublicKey failed (HTTP ${response.status}).`);
    const parsed = publicKeySchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new EbayNotificationUnavailableError('eBay getPublicKey returned a malformed key.');
    const key = importKey(parsed.data);
    if (keys.size >= MAX_CACHED_KEYS) keys.delete(keys.keys().next().value!);
    keys.set(kid, key);
    return key;
  }
  throw new EbayNotificationUnavailableError('eBay rejected the application token.');
}

/**
 * Verifies X-EBAY-SIGNATURE (base64 JSON with `kid` and a base64 DER ECDSA `signature`) over the payload.
 * eBay's SDKs verify the compact JSON serialization of the parsed message, which is the raw body as delivered;
 * both forms are tried so whitespace differences in transit cannot cause a false rejection.
 */
export async function verifyEbayNotification(rawBody: string, signatureHeader: string | null, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!signatureHeader || signatureHeader.length > 4096) return false;
  const header = parseSignatureHeader(signatureHeader);
  if (!header) return false;
  const key = await publicKey(header.kid, fetchImpl);
  if (!key) return false;
  const signature = Buffer.from(header.signature, 'base64');
  const candidates = [Buffer.from(rawBody, 'utf8')];
  try {
    const compact = Buffer.from(JSON.stringify(JSON.parse(rawBody)), 'utf8');
    if (!compact.equals(candidates[0]!)) candidates.push(compact);
  } catch {
    return false;
  }
  return candidates.some(data => {
    try {
      return verify(key.digest, data, { key: key.publicKey, dsaEncoding: 'der' }, signature);
    } catch {
      return false;
    }
  });
}

export const ebayDeletionNoticeSchema = z.looseObject({
  metadata: z.looseObject({ topic: z.string() }),
  notification: z.looseObject({
    notificationId: z.string().max(256).optional(),
    data: z.looseObject({ userId: z.string().min(1).max(256).optional() }).optional(),
  }),
});

/**
 * Deletes every Adport eBay grant of the seller, through the same repository path and audit event as a
 * disconnect. The audit trail records the notification ID only, never eBay user identifiers.
 */
export async function deleteEbayUserConnections(input: { userId: string; notificationId?: string }): Promise<{ connections: number; pendingAuthorizations: number }> {
  const digest = ebayUserDigest(input.userId);
  const details = input.notificationId ? { ebayNotificationId: input.notificationId } : undefined;
  const stored = await db()<Array<{ connectionId: string; organizationId: string }>>`
    select connection_id, organization_id from private.provider_credentials
    where provider = 'ebay' and subject_digest = ${digest}
  `;
  let connections = 0;
  for (const connection of stored) {
    // eBay documents no revocation endpoint, so a disconnect is the removal of the encrypted grant (cascading to its
    // marketplaces and any staged selection).
    if (!await removeProviderConnection(connection.organizationId, 'ebay', connection.connectionId)) continue;
    connections += 1;
    await recordAudit({ organizationId: connection.organizationId, scopes: [] }, {
      event: 'revoked', provider: 'ebay', tool: 'ebay_account_deletion', accountId: '*',
      summary: 'Removed the eBay connection because eBay reported that the seller closed their eBay account', details,
    });
  }
  // A re-authorization awaiting account selection keeps its grant encrypted for up to 30 minutes.
  const staged = await db().begin(async sql => {
    const rows = await sql<Array<{ id: string; connectionId: string; organizationId: string }>>`
      delete from private.provider_account_selections
      where provider = 'ebay' and subject_digest = ${digest}
      returning id, connection_id, organization_id
    `;
    for (const row of rows) {
      // A first-time authorization has no other grant; drop its placeholder connection as well.
      await sql`delete from public.connections connection
        where connection.id = ${row.connectionId} and connection.account_selection_id = ${row.id}
          and not exists (select 1 from private.provider_credentials where connection_id = connection.id)`;
    }
    return rows;
  });
  for (const row of staged) {
    await recordAudit({ organizationId: row.organizationId, scopes: [] }, {
      event: 'revoked', provider: 'ebay', tool: 'ebay_account_deletion', accountId: '*',
      summary: 'Discarded a pending eBay authorization because eBay reported that the seller closed their eBay account', details,
    });
  }
  return { connections, pendingAuthorizations: staged.length };
}
