import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { afterAll, expect, it } from 'vitest';
import { DEFAULT_POLICY, PolicyEngine } from '@adport/core';
import { createMockContext } from '../../../packages/core/test/fixtures/mock-provider.js';
import { closeDbForTests, db } from '@/lib/db';
import { decryptSecret } from '@/lib/crypto';
import { openPendingOperation } from '@/lib/runtime/pending-operation';
import { PostgresAuditStore, PostgresPendingStore, setOrganizationAdAccountEnabled, syncDiscoveredAccounts, upsertGoogleConnection } from '@/lib/repository';

const phase = process.env.ADPORT_RECOVERY_PHASE;
afterAll(closeDbForTests);
it.skipIf(!phase)('recovers a scoped credential, enabled selection, pending approval and linked audit event', async () => {
  if (process.env.ADPORT_CI_INTEGRATION !== '1' || process.env.ADPORT_RUN_DATABASE_TESTS !== '1'
    || new URL(process.env.SUPABASE_DB_URL!).hostname !== '127.0.0.1') throw new Error('Disposable stack required');
  const [project] = await db()<Array<{ id: string; createdBy: string }>>`
    select p.id,p.created_by from public.organizations p join public.organization_groups g on g.id=p.organization_group_id
    join private.annual_contracts c on c.organization_id=g.id where c.customer_id='cus_recovery'`;
  const organizationId = project!.id, userId = project!.createdBy;
  const auth = await db()`select id from auth.users where id=${userId} and email='restore-fixture@example.test' and email_confirmed_at is not null`;
  expect(auth).toHaveLength(1);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  if (new URL(url).hostname !== '127.0.0.1') throw new Error('Loopback storage required');
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const storage = createClient(url, process.env.SUPABASE_SECRET_KEY!, options).storage;
  const anonymous = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, options).storage;
  const source = 'recovery-source', target = 'recovery-copy';
  const path = organizationId + '/fixture.bin';
  const bytes = Buffer.from('private fixture for ' + organizationId);
  if (phase === 'seed') {
    expect((await storage.createBucket(source, { public: false })).error).toBeNull();
    expect((await storage.from(source).upload(path, bytes)).error).toBeNull();
  } else {
    const archive = await storage.from(source).download(path);
    expect(archive.error).toBeNull();
    expect((await storage.createBucket(target, { public: false })).error).toBeNull();
    expect((await storage.from(target).upload(path, await archive.data!.arrayBuffer())).error).toBeNull();
    const recovered = await storage.from(target).download(path);
    expect(recovered.error).toBeNull();
    expect(createHash('sha256').update(Buffer.from(await recovered.data!.arrayBuffer())).digest('hex'))
      .toBe(createHash('sha256').update(bytes).digest('hex'));
    expect((await anonymous.from(target).download(path)).error).toBeTruthy();
  }
  const principal = { organizationId, userId, scopes: ['tools:write'] };
  const accountId = '1234567890';
  if (phase === 'seed') {
    await upsertGoogleConnection({ organizationId, userId, refreshToken: 'fixture-only', accessibleCustomerIds: [accountId] });
    const [connection] = await db()`select id from public.connections where organization_id=${organizationId} and provider='google'`;
    await syncDiscoveredAccounts({ organizationId, connectionId: connection!.id, provider: 'google',
      accounts: [{ provider: 'google', id: accountId, name: 'Fixture', currency: 'EUR' }], maxActiveAccounts: 1 });
    await setOrganizationAdAccountEnabled({ principal: { ...principal, role: 'owner' }, provider: 'google', accountId,
      enabled: true, maxActiveAccounts: 1, currentPlan: 'Reader', recommendedPlan: 'pro' });
    const engine = new PolicyEngine(DEFAULT_POLICY, new PostgresPendingStore(principal), new PostgresAuditStore(principal));
    const { ctx, registry } = await createMockContext({ engine });
    expect(await registry.call('mock_set_campaign_status', { account_id: 'mock-1', campaign_id: 'c1', status: 'PAUSED' }, ctx))
      .toMatchObject({ status: 'pending_validation' });
  }
  const rows = await db()`select c.ciphertext,p.id,p.operation from private.provider_credentials c
    join public.connections k on k.id=c.connection_id and k.organization_id=c.organization_id
    join public.organization_ad_accounts a on a.connection_id=k.id and a.organization_id=c.organization_id
    join public.pending_operations p on p.organization_id=c.organization_id
    join public.audit_events e on e.pending_id=p.id and e.organization_id=p.organization_id
    where c.organization_id=${organizationId} and a.enabled and a.account_id=${accountId}
      and p.consumed_at is null and e.event='validated'`;
  expect(rows).toHaveLength(1);
  const row = rows[0]!;
  expect(decryptSecret(row.ciphertext, 'connection:' + organizationId + ':google')).toMatchObject({ refreshToken: 'fixture-only' });
  expect(() => decryptSecret(row.ciphertext, 'connection:other:google')).toThrow();
  expect(openPendingOperation(organizationId, row.id, row.operation).accountId).toBe('mock-1');
  expect(() => openPendingOperation('other', row.id, row.operation)).toThrow();
});
