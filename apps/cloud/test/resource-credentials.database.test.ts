import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { resourceSecretKey } from '@adport/core';
import { PostgresResourceSecretStore } from '@/lib/connections/resource-credentials';
import { resolveMembership } from '@/lib/repository';
import { closeDbForTests, db } from '@/lib/db';
import { admin, createTestUser, describeDatabase } from './fixtures/supabase';

describeDatabase('private resource credential database boundary', () => {
  const projects: string[] = [], users: string[] = [];
  const scope = { provider: 'spotify', accountId: randomUUID(), businessId: randomUUID(), resourceId: randomUUID(), credentialId: randomUUID() };
  let sql: ReturnType<typeof postgres>, owner: PostgresResourceSecretStore, other: PostgresResourceSecretStore;
  beforeAll(async () => {
    if (!['localhost', '127.0.0.1'].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname) || !['localhost', '127.0.0.1'].includes(new URL(process.env.SUPABASE_DB_URL!).hostname)) throw new Error('Resource credential tests require local Supabase.');
    sql = postgres(process.env.SUPABASE_DB_URL!, { max: 1, prepare: false });
    for (let index = 0; index < 2; index++) {
      const { id } = await createTestUser('resource-vault');
      users.push(id);projects.push((await resolveMembership(id)).organizationId);
    }
    const store = (index: number) => new PostgresResourceSecretStore({ organizationId: projects[index]!, userId: users[index]!, role: 'owner', scopes: ['tools:read', 'tools:write'] }, 'spotify', new Set([scope.accountId]));
    owner = store(0);other = store(1);
  });
  afterAll(async () => {
    if (projects.length) await db()`delete from public.organizations where id in ${db()(projects)}`;
    for (const user of users) await admin.auth.admin.deleteUser(user);
    await sql?.end({ timeout: 2 });await closeDbForTests();
  });
  it('separates projects and encrypts immutable credentials under concurrent writes', async () => {
    const results = await Promise.all([owner.putIfAbsent(scope, 'first-local-fixture'), owner.putIfAbsent(scope, 'second-local-fixture')]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await owner.get(scope)).toBe(results[0] ? 'first-local-fixture' : 'second-local-fixture');
    expect(await other.get(scope)).toBeUndefined();expect(await other.has(scope)).toBe(false);expect(await other.delete(scope)).toBe(false);
    const rows = await sql`select ciphertext from private.provider_resource_credentials where organization_id = ${projects[0]!} and resource_key = ${resourceSecretKey(scope)}`;
    expect(rows).toHaveLength(1);expect(rows[0]!.ciphertext).not.toContain('local-fixture');
  });
  it('replaces a credential, and keeps the old one when the new one cannot be stored', async () => {
    await owner.replace(scope, 'replaced-local-fixture');
    expect(await owner.get(scope)).toBe('replaced-local-fixture');
    await expect(owner.replace(scope, '')).rejects.toThrow(/Invalid resource credential/);
    expect(await owner.get(scope)).toBe('replaced-local-fixture');
    expect(await other.has(scope)).toBe(false);
  });
  it('rejects ciphertext transplanted into another project and denies API roles at SQL level', async () => {
    await other.putIfAbsent(scope, 'other-local-fixture');
    await sql`update private.provider_resource_credentials set ciphertext = (select ciphertext from private.provider_resource_credentials where organization_id = ${projects[0]!} and resource_key = ${resourceSecretKey(scope)}) where organization_id = ${projects[1]!} and resource_key = ${resourceSecretKey(scope)}`;
    await expect(other.get(scope)).rejects.toThrow();
    const rows = await sql`select has_table_privilege('anon', 'private.provider_resource_credentials', 'select') as anon_read,
      has_table_privilege('authenticated', 'private.provider_resource_credentials', 'select') as member_read,
      has_table_privilege('authenticated', 'private.provider_resource_credentials', 'insert') as member_write,
      (select relrowsecurity from pg_class where oid = 'private.provider_resource_credentials'::regclass) as rls`;
    expect(rows[0]).toMatchObject({ anon_read: false, member_read: false, member_write: false, rls: true });
    expect(await owner.delete(scope)).toBe(true);expect(await owner.has(scope)).toBe(false);
  });
});
