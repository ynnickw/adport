import 'server-only';
import { createHash } from 'node:crypto';
import { db } from '@/lib/db';
import { decryptSecret, encryptSecret } from '@/lib/crypto';
import { recordAudit } from '../../repository';
import type { StoredAppleCredential } from '../../types';
import { selectionAad } from '../account-selection';

/** Finds the other connections of one Apple Ads user without storing the user ID itself. */
export function appleUserDigest(userId: number | string): string {
  return createHash('sha256').update(`apple-ads-user:${userId}`).digest('hex');
}

/**
 * Apple keeps one grant per Apple Ads user and app: a new sign-in ends the previous refresh token.
 * Without this, connecting a second project would silently break the first one, also when the new
 * sign-in fails later. The new grant belongs to the same Apple user, so account access stays as it was.
 * Only projects that the person signing in manages are updated.
 */
export async function shareAppleGrant(userId: string, credential: StoredAppleCredential): Promise<void> {
  const { refreshToken, userDigest } = credential;
  if (!userDigest) return;
  await db().begin(async sql => {
    // An open account picker holds the grant that it stores when the accounts are saved. Lock pickers
    // first: saving one takes the same locks in this order.
    const pickers = await sql<Array<{ id: string; organizationId: string; ciphertext: string }>>`
      select staged.id, staged.organization_id, staged.ciphertext
      from private.provider_account_selections staged
      join private.project_memberships access on access.organization_id = staged.organization_id
        and access.user_id = ${userId} and access.role in ('owner', 'admin')
      where staged.provider = 'apple' and staged.subject_digest = ${userDigest}
      order by staged.id
      for update of staged
    `;
    for (const picker of pickers) {
      const aad = selectionAad(picker.organizationId, picker.id);
      const staged = decryptSecret<{ grant: { credential: StoredAppleCredential } }>(picker.ciphertext, aad);
      const grant = { ...staged.grant, credential: { ...staged.grant.credential, refreshToken } };
      await sql`update private.provider_account_selections set ciphertext = ${encryptSecret({ ...staged, grant }, aad)} where id = ${picker.id}`;
    }
    const rows = await sql<Array<{ connectionId: string; organizationId: string; ciphertext: string }>>`
      select stored.connection_id, stored.organization_id, stored.ciphertext
      from private.provider_credentials stored
      join private.project_memberships access on access.organization_id = stored.organization_id
        and access.user_id = ${userId} and access.role in ('owner', 'admin')
      where stored.provider = 'apple' and stored.subject_digest = ${userDigest}
      order by stored.connection_id
      for update of stored
    `;
    for (const row of rows) {
      const aad = `connection:${row.organizationId}:apple`;
      const previous = decryptSecret<StoredAppleCredential>(row.ciphertext, aad);
      await sql`
        update private.provider_credentials
        set ciphertext = ${encryptSecret({ ...previous, refreshToken }, aad)}, updated_at = now()
        where connection_id = ${row.connectionId}
      `;
      await recordAudit({ organizationId: row.organizationId, userId, scopes: [] }, {
        event: 'note', provider: 'apple', tool: 'oauth_connect', accountId: '*',
        summary: 'Renewed the Apple Ads sign-in because the same Apple login signed in again',
      }, sql);
    }
  });
}
