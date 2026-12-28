import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as reddit from '@adport/provider-reddit';
import * as tiktok from '@adport/provider-tiktok';
import { PostgresRedditCatalogAccessStore } from '@/lib/connections/platforms/reddit-catalog-access';
import { PostgresTikTokCatalogAccessStore } from '@/lib/connections/platforms/tiktok-catalog-access';

const mocks = vi.hoisted(() => ({ backend: undefined as unknown }));
vi.mock('@/lib/db', () => ({ db: () => mocks.backend }));
type Access = Pick<typeof tiktok, 'catalogGrant' | 'creationScope' | 'requireCatalogAccess'>;
type Store = Required<tiktok.TikTokCatalogAccessStore>;
type StoreClass = new (...args: ConstructorParameters<typeof PostgresTikTokCatalogAccessStore>) => Store;
const platforms = [{
  provider: 'tiktok', access: tiktok as Access, CatalogAccessStore: PostgresTikTokCatalogAccessStore as StoreClass,
  accountId: '7111000000000000001', business: (id: string) => id,
  migrations: ['20261105103646_tiktok_catalog_project_access.sql', '20261119135249_tiktok_catalog_migration_access.sql'],
  database: process.env.ADPORT_CATALOG_DISPOSABLE_DB_URL, confirmed: process.env.ADPORT_CATALOG_DISPOSABLE_DB,
  databasePath: /^\/adport_catalog_scope_qa(?:_[a-f0-9]+)?$/,
}, {
  provider: 'reddit', access: reddit as Access, CatalogAccessStore: PostgresRedditCatalogAccessStore as StoreClass,
  accountId: 'a2_qa', business: (id: string) => `00000000-0000-0000-0000-${id.padStart(12, '0')}`,
  migrations: ['20261105202845_reddit_catalog_project_access.sql'],
  database: process.env.ADPORT_REDDIT_CATALOG_DISPOSABLE_DB_URL, confirmed: process.env.ADPORT_REDDIT_CATALOG_DISPOSABLE_DB,
  databasePath: /^\/adport_reddit_catalog_scope_qa(?:_[a-f0-9]+)?$/,
}];

for (const { provider, access, CatalogAccessStore, accountId, business, migrations, database, confirmed, databasePath } of platforms) describe.skipIf(!database)(`disposable Postgres ${provider} catalog authorization`, () => {
  const { catalogGrant, creationScope, requireCatalogAccess } = access, table = `private.${provider}_catalog_access`;
  let admin: ReturnType<typeof postgres>, backend: ReturnType<typeof postgres>, owner: Store, other: Store;
  const projects = [randomUUID(), randomUUID()], connections = [randomUUID(), randomUUID()];
  const scope = { accountId, businessId: business('111'), resourceId: '222', kind: 'catalog' as const };
  beforeAll(async () => {
    const target = new URL(database!);
    if (!['127.0.0.1', 'localhost'].includes(target.hostname) || !databasePath.test(target.pathname) || confirmed !== '1') throw new Error('This test requires an explicitly created disposable catalog-scope database.');
    admin = postgres(database!, { max: 2, prepare: false, transform: { column: postgres.camel.column } });
    await admin.unsafe(`create schema private;
      do $$ begin if not exists(select 1 from pg_roles where rolname = 'adport_backend') then create role adport_backend nologin; end if; end $$;
      do $$ begin if not exists(select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if; end $$;
      do $$ begin if not exists(select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if; end $$;
      grant adport_backend to postgres;
      create table public.organizations(id uuid primary key);
      create table public.connections(id uuid primary key, status text not null, account_selection_id uuid);
      create table public.organization_ad_accounts(organization_id uuid not null references public.organizations(id), provider text not null, account_id text not null, connection_id uuid not null references public.connections(id), enabled boolean not null, primary key(organization_id, provider, account_id));
      grant usage on schema private, public to adport_backend;
      grant select, update on public.organizations, public.connections, public.organization_ad_accounts to adport_backend;`);
    for (const filename of migrations) await admin.unsafe(await readFile(resolve(import.meta.dirname, '../../../supabase/migrations', filename), 'utf8'));
    for (let index = 0; index < projects.length; index++) {
      await admin`insert into public.organizations(id) values(${projects[index]!})`;
      await admin`insert into public.connections(id, status) values(${connections[index]!}, 'connected')`;
      await admin`insert into public.organization_ad_accounts(organization_id, provider, account_id, connection_id, enabled) values(${projects[index]!}, ${provider}, ${scope.accountId}, ${connections[index]!}, true)`;
    }
    backend = postgres(database!, { max: 4, prepare: false, connection: { role: 'adport_backend' }, transform: { column: postgres.camel.column } });mocks.backend = backend;
    const store = (index: number) => new CatalogAccessStore({ organizationId: projects[index]!, userId: randomUUID(), role: 'owner', scopes: ['tools:read', 'tools:write', 'connections:manage'] }, new Set([scope.accountId]), true);
    owner = store(0);other = store(1);
  });
  afterEach(async () => {
    if (!admin) return;
    await admin`update public.organization_ad_accounts set enabled = true`;
    await admin`update public.connections set status = 'connected', account_selection_id = null`;
  });
  afterAll(async () => { await backend?.end({ timeout: 2 });await admin?.end({ timeout: 2 }); });

  it('isolates projects sharing the same native advertiser and preserves immutable scope hashes', async () => {
    const absent = await owner.get(scope);expect(absent).toEqual(catalogGrant(scope));
    const selected = await owner.compareAndSet(scope, absent.hash, 'read');expect(selected).toMatchObject({ mode: 'read', revision: 1 });expect(await other.get(scope)).toEqual(catalogGrant(scope));expect(await other.list(scope.accountId)).toEqual([]);
    expect((await owner.list(scope.accountId))[0]).toEqual(selected);expect((await owner.get({ ...scope, businessId: business('999') })).mode).toBe('none');expect((await owner.get({ ...scope, resourceId: '999' })).mode).toBe('none');
  });
  it('serializes concurrent updates and rejects stale approvals instead of overwriting', async () => {
    const target = { ...scope, resourceId: '223' }, before = await owner.get(target);
    const result = await Promise.allSettled([owner.compareAndSet(target, before.hash, 'read'), owner.compareAndSet(target, before.hash, 'write')]);expect(result.filter(value => value.status === 'fulfilled')).toHaveLength(1);expect((await owner.get(target)).revision).toBe(1);
    await expect(owner.compareAndSet(target, before.hash, 'none')).rejects.toThrow('changed');expect((await owner.get(target)).revision).toBe(1);
  });
  it('permits revocation on disabled/disconnected accounts and denies native access or new grants', async () => {
    const target = { ...scope, resourceId: '224' }, before = await owner.get(target);await owner.compareAndSet(target, before.hash, 'write');
    await admin`update public.organization_ad_accounts set enabled = false where organization_id = ${projects[0]!}`;await admin`update public.connections set status = 'revoked' where id = ${connections[0]!}`;
    const observed = await owner.get(target);expect(observed.mode).toBe('write');await expect(requireCatalogAccess(owner, target)).rejects.toThrow('disabled, disconnected');
    const revoked = await owner.compareAndSet(target, observed.hash, 'none');expect(revoked).toMatchObject({ mode: 'none', revision: 2 });await expect(owner.compareAndSet(target, revoked.hash, 'read')).rejects.toThrow('disabled, disconnected');
  });
  it('enforces private-schema privileges and RLS and refuses malformed/cross-account grants', async () => {
    const checks = await admin`select has_table_privilege('anon', ${table}, 'select') as anon_read,
      has_table_privilege('authenticated', ${table}, 'select') as authenticated_read,
      has_table_privilege('adport_backend', ${table}, 'select') as backend_read,
      has_table_privilege('adport_backend', ${table}, 'delete') as backend_delete,
      (select relrowsecurity from pg_class where oid = ${table}::regclass) as rls`;
    expect(checks[0]).toMatchObject({ anonRead: false, authenticatedRead: false, backendRead: true, backendDelete: false, rls: true });
    await expect(admin.begin(sql => sql.unsafe(`set local role authenticated; select * from ${table}`))).rejects.toMatchObject({ code: '42501' });
    await expect(admin`insert into ${admin(table)}(organization_id, account_id, business_id, resource_kind, resource_id, access_mode) values(${projects[0]!}, ${scope.accountId}, ${scope.businessId}, 'catalog', '999', 'create')`).rejects.toMatchObject({ code: '23514' });
    await expect(admin`insert into ${admin(table)}(organization_id, account_id, business_id, resource_kind, resource_id, access_mode) values(${projects[0]!}, '999', ${scope.businessId}, 'catalog', '999', 'read')`).rejects.toMatchObject({ code: '23503' });
  });
  it.runIf(provider === 'reddit')('limits Reddit resource IDs to 256 characters', async () => {
    await admin`insert into ${admin(table)}(organization_id, account_id, business_id, resource_kind, resource_id, access_mode) values(${projects[0]!}, ${scope.accountId}, ${scope.businessId}, 'catalog', ${'x'.repeat(256)}, 'read')`;
    await expect(admin`insert into ${admin(table)}(organization_id, account_id, business_id, resource_kind, resource_id, access_mode) values(${projects[0]!}, ${scope.accountId}, ${scope.businessId}, 'catalog', ${'x'.repeat(257)}, 'read')`).rejects.toMatchObject({ code: '23514' });
  });
  const agent = (scopes = ['tools:read', 'tools:write']) => new CatalogAccessStore({ organizationId: projects[0]!, apiKeyId: randomUUID(), role: 'member', scopes }, new Set([scope.accountId]));
  it.runIf(provider === 'tiktok')('stores transfer delegation separately and rechecks project, write access, revocation and valid mode constraints', async () => {
    const transfer = tiktok.migrationScope(scope.accountId, '400', '401'), current = await owner.get(transfer);
    const delegated = await owner.compareAndSet(transfer, current.hash, 'migrate');expect(await tiktok.requireCatalogMigrationAccess(agent(), transfer, true)).toEqual(delegated);
    await expect(agent().compareAndSet(transfer, delegated.hash, 'none')).rejects.toThrow('signed-in');
    await expect(tiktok.requireCatalogMigrationAccess(agent(['tools:read']), transfer, true)).rejects.toThrow('writable');
    expect((await other.get(transfer)).mode).toBe('none');expect((await agent().get({ ...transfer, kind: 'catalog' })).mode).toBe('none');
    await expect(admin`insert into ${admin(table)}(organization_id, account_id, business_id, resource_kind, resource_id, access_mode) values(${projects[0]!}, ${scope.accountId}, '400', 'catalog_migration', '402', 'write')`).rejects.toMatchObject({ code: '23514' });
    await owner.compareAndSet(transfer, delegated.hash, 'none');await expect(tiktok.requireCatalogMigrationAccess(agent(), transfer, true)).rejects.toThrow('attest');
  });
  it('adopts an exact new catalog under creation delegation without granting the agent permission administration', async () => {
    const parent = creationScope(scope.accountId, business('301')), current = await owner.get(parent), delegated = await owner.compareAndSet(parent, current.hash, 'create'), target = { ...scope, businessId: business('301'), resourceId: '302' };
    expect(agent().canManage).toBe(false);const result = await agent().adoptCreated(target, delegated.hash);expect(result).toMatchObject({ mode: 'write', revision: 1 });expect(await owner.get(target)).toEqual(result);expect((await other.get(target)).mode).toBe('none');
    await expect(agent().compareAndSet(parent, delegated.hash, 'none')).rejects.toThrow('signed-in');await expect(agent().adoptCreated(target, delegated.hash)).rejects.toThrow('owner decision');await owner.compareAndSet(parent, delegated.hash, 'none');expect((await agent().get(target)).mode).toBe('write');
  });
  it('refuses stale, foreign, readonly and disabled creation adoption and preserves child owner decisions', async () => {
    const parent = creationScope(scope.accountId, business('310')), delegated = await owner.compareAndSet(parent, (await owner.get(parent)).hash, 'create'), target = { ...scope, businessId: business('310'), resourceId: '311' };
    await expect(agent(['tools:read']).adoptCreated(target, delegated.hash)).rejects.toThrow('writable');await expect(agent().adoptCreated({ ...target, businessId: business('999') }, delegated.hash)).rejects.toThrow('delegation changed');
    const child = await owner.compareAndSet(target, (await owner.get(target)).hash, 'none');await expect(agent().adoptCreated(target, delegated.hash)).rejects.toThrow('owner decision');expect(await owner.get(target)).toEqual(child);
    await admin`update public.organization_ad_accounts set enabled = false where organization_id = ${projects[0]!}`;await expect(agent().adoptCreated({ ...target, resourceId: '312' }, delegated.hash)).rejects.toThrow('disabled, disconnected');
  });
  it('serializes revocation ahead of a waiting adoption and rechecks the delegation inside its transaction', async () => {
    const parent = creationScope(scope.accountId, business('320')), delegated = await owner.compareAndSet(parent, (await owner.get(parent)).hash, 'create'), target = { ...scope, businessId: business('320'), resourceId: '321' };let revocation!: Promise<unknown>, adoption!: Promise<unknown>;
    await admin.begin(async sql => {
      await sql`select account_id from public.organization_ad_accounts where organization_id = ${projects[0]!} for update`;
      revocation = owner.compareAndSet(parent, delegated.hash, 'none');
      await vi.waitFor(async () => { const rows = await admin`select pid from pg_stat_activity where usename = 'postgres' and application_name = 'postgres.js' and wait_event_type = 'Lock'`;expect(rows.length).toBeGreaterThan(0); });
      adoption = agent().adoptCreated(target, delegated.hash);void adoption.catch(() => {});
      await vi.waitFor(async () => { const rows = await admin`select pid from pg_stat_activity where application_name = 'postgres.js' and wait_event_type = 'Lock'`;expect(rows.length).toBeGreaterThan(1); });
    });
    await revocation;await expect(adoption).rejects.toThrow('delegation changed');expect((await owner.get(target)).mode).toBe('none');
  });
  it('removes catalog grants when their imported advertiser is removed', async () => {
    const target = { ...scope, resourceId: '225' }, current = await other.get(target);await other.compareAndSet(target, current.hash, 'read');await admin`delete from public.organization_ad_accounts where organization_id = ${projects[1]!}`;
    const rows = await admin`select * from ${admin(table)} where organization_id = ${projects[1]!}`;expect(rows).toHaveLength(0);
  });
});
