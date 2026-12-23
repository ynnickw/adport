import 'server-only';
import { createHash } from 'node:crypto';
import type postgres from 'postgres';
import { decryptSecret, encryptSecret } from '@/lib/crypto';
import { recordAudit } from '../../repository';
import type { StoredAppleCredential } from '../../types';

/** Finds the other connections of one Apple Ads user without storing the user ID itself. */
export function appleUserDigest(userId: number | string): string {
  return createHash('sha256').update(`apple-ads-user:${userId}`).digest('hex');
}

/**
 * Apple keeps one grant per Apple Ads user and app: a new sign-in ends the previous refresh token.
 * Without this, connecting a second project would silently break the first one. The new grant belongs
 * to the same Apple user, so account access stays as it was. Only projects that the person signing in
 * manages are updated.
 */
export async function shareAppleGrant(input: {
  sql: postgres.TransactionSql; userId: string; credential: StoredAppleCredential;
}): Promise<void> {
  const { sql, userId, credential } = input;
  if (!credential.userDigest) return;
  const rows = await sql<Array<{ connectionId: string; organizationId: string; ciphertext: string }>>`
    select stored.connection_id, stored.organization_id, stored.ciphertext
    from private.provider_credentials stored
    join private.project_memberships access on access.organization_id = stored.organization_id
      and access.user_id = ${userId} and access.role in ('owner', 'admin')
    where stored.provider = 'apple' and stored.subject_digest = ${credential.userDigest}
    order by stored.connection_id
    for update of stored
  `;
  for (const row of rows) {
    const aad = `connection:${row.organizationId}:apple`;
    const previous = decryptSecret<StoredAppleCredential>(row.ciphertext, aad);
    await sql`
      update private.provider_credentials
      set ciphertext = ${encryptSecret({ ...previous, refreshToken: credential.refreshToken }, aad)}, updated_at = now()
      where connection_id = ${row.connectionId}
    `;
    await recordAudit({ organizationId: row.organizationId, userId, scopes: [] }, {
      event: 'note', provider: 'apple', tool: 'oauth_connect', accountId: '*',
      summary: 'Renewed the Apple Ads sign-in because the same Apple login signed in again',
    }, sql);
  }
}
