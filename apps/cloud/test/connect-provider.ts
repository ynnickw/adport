import { encryptSecret } from '@/lib/crypto';
import { db } from '@/lib/db';
import { credentialSubjectDigest, type CloudProvider, type ProviderCredentialMap } from '@/lib/types';

/** Store a connection with its encrypted credential, as a saved account selection leaves it. */
export async function connectProvider<P extends CloudProvider>({ organizationId, userId, provider, credential }: {
  organizationId: string;
  userId: string;
  provider: P;
  credential: ProviderCredentialMap[P];
}): Promise<string> {
  const [connection] = await db()<Array<{ id: string }>>`
    insert into public.connections (organization_id, provider, connected_by) values (${organizationId}, ${provider}, ${userId})
    on conflict (organization_id, provider) do update set connected_by = excluded.connected_by returning id
  `;
  await db()`
    insert into private.provider_credentials (connection_id, organization_id, provider, ciphertext, subject_digest)
    values (${connection!.id}, ${organizationId}, ${provider}, ${encryptSecret(credential, `connection:${organizationId}:${provider}`)},
      ${credentialSubjectDigest(provider, credential)})
    on conflict (connection_id) do update set ciphertext = excluded.ciphertext, subject_digest = excluded.subject_digest
  `;
  return connection!.id;
}
