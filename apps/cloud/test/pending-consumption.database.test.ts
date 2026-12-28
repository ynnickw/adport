import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { AdportError, DEFAULT_POLICY, PolicyEngine, hashOperation, type PendingOperation, type Policy, type WriteOperation, trackWriteRequest } from '@adport/core';
import { createMockContext, MockProvider } from '../../../packages/core/test/fixtures/mock-provider.js';
import { createMcpServer } from '@adport/mcp';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, closeDbForTests } from '@/lib/db';
import { PostgresPendingStore, PostgresAuditStore, getOrganizationPolicy, resolveMembership, listPendingOperations } from '@/lib/repository';
import { readApprovalState } from '@/lib/mcp/approval-state';
import { updateOrganizationSettings } from '@/lib/organizations/tenant-admin';

const describeDatabase = process.env.ADPORT_RUN_DATABASE_TESTS === '1' ? describe : describe.skip;
describeDatabase('atomic project approval consumption', () => {
  const users: string[] = [], projects: string[] = [];
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const principal = (index = 0) => ({ organizationId: projects[index]!, userId: users[index]!, role: 'owner' as const, scopes: ['tools:read', 'tools:write'] });
  const store = (index = 0) => new PostgresPendingStore(principal(index));
  const op: WriteOperation = { provider: 'mock', tool: 'mock_set_budget', accountId: 'mock-1', kind: 'update', payload: { campaign_id: 'c1', daily_budget_micros: 12_000_000 } };
  function pending(expiresAt = new Date(Date.now() + 60_000).toISOString()): PendingOperation {
    return { id: randomUUID(), provider: 'mock', opHash: 'fixture-hash', op, preview: { summary: 'Synthetic policy fixture', changes: [], coercions: [], budgetDeltas: [], serverValidated: false }, createdAt: new Date(Date.now() - 60_000).toISOString(), expiresAt };
  }
  beforeAll(async () => {
    if (!['127.0.0.1', 'localhost'].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname)) throw new Error('These mutation fixtures require local Supabase.');
    for (let index = 0; index < 2; index++) {
      const result = await admin.auth.admin.createUser({ email: `pending-${randomUUID()}@example.com`, password: `Local-${randomUUID()}`, email_confirm: true });
      if (!result.data.user) throw result.error;
      users.push(result.data.user.id); projects.push((await resolveMembership(result.data.user.id)).organizationId);
    }
  });
  afterAll(async () => {
    if (projects.length) await db()`delete from public.organizations where id in ${db()(projects)}`;
    for (const user of users) await admin.auth.admin.deleteUser(user);
    await closeDbForTests();
  });

  it('rejects foreign, mismatched and expired tokens and permits one concurrent claimant', async () => {
    const value = pending(); await store().put(value);
    expect(await store(1).consume(value.id, value.opHash)).toBe(false);
    expect(await store().consume(value.id, 'different-hash')).toBe(false); expect(await store().get(value.id)).toBeDefined();
    const results = await Promise.all(Array.from({ length: 8 }, () => store().consume(value.id, value.opHash)));
    expect(results.filter(Boolean)).toHaveLength(1); expect(await store().get(value.id)).toBeUndefined();
    expect(await store().unavailableReason(value.id, value.opHash)).toBe('used');
    expect(await store(1).unavailableReason(value.id, value.opHash)).toBeUndefined();
    expect(await store().unavailableReason(value.id, 'different-hash')).toBeUndefined();
    const expired = pending(); await store().put(expired);
    await db()`update public.pending_operations set expires_at = clock_timestamp() - interval '1 second' where id = ${expired.id}`;
    expect(await store().consume(expired.id, expired.opHash)).toBe(false);
    await store().sweep();
    expect(await store().unavailableReason(expired.id, expired.opHash)).toBe('expired');
  });

  it('closes a declined preview once, records who declined it and tells the assistant', async () => {
    const value = pending(); value.opHash = hashOperation(op, DEFAULT_POLICY); await store().put(value);
    expect((await listPendingOperations(projects[0]!, 50, { policy: DEFAULT_POLICY })).find(row => row.id === value.id)?.dashboardApproval).toBe('ready');
    expect(await store(1).decline(value.id)).toBe(false);
    expect((await Promise.all([store().decline(value.id), store().decline(value.id)])).filter(Boolean)).toHaveLength(1);
    expect(await store().consume(value.id, value.opHash)).toBe(false);
    expect(await store().state(value.id)).toEqual({ state: 'used', outcome: 'NOT_STARTED' });
    expect(await db()`select event, summary, actor_user_id, account_id from public.audit_events where pending_id = ${value.id}`)
      .toEqual([{ event: 'rejected', summary: 'Declined: Synthetic policy fixture', actorUserId: users[0], accountId: op.accountId }]);
    const engine = new PolicyEngine(DEFAULT_POLICY, store(), new PostgresAuditStore(principal()));
    await expect(engine.apply(new MockProvider(), op, value.id)).rejects.toThrow('A person declined this change in Adport.');
  });

  it('reports where a preview stands, only to connections that may use its project', async () => {
    const at = (seconds: number, payload: Record<string, unknown> = {}) => ({ ...pending(), op: { ...op, payload: { ...op.payload, ...payload } }, createdAt: new Date(Date.now() - seconds * 1000).toISOString() });
    const first = at(30), elsewhere = at(20, { campaign_id: 'c2' }), second = at(10, { daily_budget_micros: 11_000_000 });
    for (const value of [first, elsewhere]) await store().put(value);
    expect(await store().state(first.id)).toEqual({ state: 'open' });
    await store().put(second);
    expect([await store().state(first.id), await store().state(elsewhere.id), await store().state(second.id)]).toEqual([{ state: 'replaced' }, { state: 'open' }, { state: 'open' }]);
    expect(await store(1).state(first.id)).toBeUndefined();
    expect(await readApprovalState(principal(1), second.id)).toBeUndefined();
    expect(await readApprovalState({ ...principal(1), oauthProjectIds: [projects[1]!, projects[0]!] }, second.id)).toEqual({ state: 'open' });
    expect(await store().consume(second.id, second.opHash)).toBe(true);
    expect([await store().state(second.id), await store().state(first.id)]).toEqual([{ state: 'used' }, { state: 'replaced' }]);
    await new PostgresAuditStore(principal()).append({ event: 'applied', provider: 'mock', tool: op.tool, accountId: op.accountId, pendingId: second.id, summary: 'Synthetic result' });
    expect(await store().state(second.id)).toEqual({ state: 'applied' });
    for (const value of [first, elsewhere]) await store().delete(value.id);
  });

  it('seals stored payloads, keeps dashboard summaries free of arguments, and reads legacy rows', async () => {
    const value = pending(); value.op = { ...op, payload: { ...op.payload, password: 'synthetic-private-password' } };
    await store().put(value);
    const rows = await db()<Array<{ operation: unknown }>>`select operation from public.pending_operations where id = ${value.id} and organization_id = ${projects[0]!}`;
    expect(JSON.stringify(rows[0]!.operation)).not.toContain('synthetic-private-password');
    expect((await store().get(value.id))?.op).toEqual(value.op);
    expect((await listPendingOperations(projects[0]!)).find(row => row.id === value.id)?.operation).toEqual({ tool: op.tool, accountId: op.accountId, kind: op.kind });
    // The review of an ad platform shows what will change, without credentials or personal data.
    const upload = { ...pending(), provider: 'google' }; upload.op = { ...op, provider: 'google', payload: { name: 'Buyers', password: 'synthetic-private-password', emails: ['private@example.com'] } };
    await store().put(upload);
    const listed = (await listPendingOperations(projects[0]!)).find(row => row.id === upload.id)!;
    expect(listed.preview.review?.fields).toContainEqual({ label: 'Name', after: 'Buyers' });
    expect(JSON.stringify(listed)).not.toMatch(/synthetic-private-password|private@example\.com/);
    await store().delete(upload.id);
    const other = pending(); await store().put(other);
    await db()`update public.pending_operations set operation = ${db().json(rows[0]!.operation as never)} where id = ${other.id} and organization_id = ${projects[0]!}`;
    await expect(store().get(other.id)).rejects.toThrow('could not be verified');
    await store().delete(other.id);
    await db()`update public.pending_operations set operation = ${db().json(value.op as never)} where id = ${value.id} and organization_id = ${projects[0]!}`;
    expect((await store().get(value.id))?.op).toEqual(value.op);
    await store().delete(value.id);
  });

  const savePolicy = async (policy: Policy) => updateOrganizationSettings(principal(), policy, await getOrganizationPolicy(projects[0]!));

  it('blocks agent claims from a stale runtime after dashboard approval is enabled', async () => {
    const policy = { ...DEFAULT_POLICY, require_dashboard_approval: true };
    const provider = new MockProvider();
    const apply = vi.spyOn(provider, 'applyWrite');
    const audit = new PostgresAuditStore(principal());
    const agent = new PolicyEngine(DEFAULT_POLICY, store(), audit);
    const old = await agent.validate(provider, op);
    try {
      await savePolicy(policy);
      await savePolicy(DEFAULT_POLICY);
      expect((await getOrganizationPolicy(projects[0]!)).require_dashboard_approval).toBe(true);
      await expect(agent.apply(provider, op, old.pendingOperationId)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
      expect(await store().get(old.pendingOperationId)).toBeDefined();
      expect(apply).not.toHaveBeenCalled();

      const { pendingOperationId } = await new PolicyEngine(policy, store(), audit).validate(provider, op);
      expect((await listPendingOperations(projects[0]!, 1, { policy, pendingId: pendingOperationId })).map(row => row.id)).toEqual([pendingOperationId]);
      expect(await listPendingOperations(projects[1]!, 1, { policy, pendingId: pendingOperationId })).toEqual([]);
      const dashboard = () => new PolicyEngine(policy, new PostgresPendingStore(principal(), pendingOperationId), audit, { dashboardOperationId: pendingOperationId });
      const results = await Promise.allSettled([dashboard().apply(provider, op, pendingOperationId), dashboard().apply(provider, op, pendingOperationId)]);
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(apply).toHaveBeenCalledOnce();
      expect(await store().get(pendingOperationId)).toBeUndefined();
    } finally {
      await savePolicy({ ...DEFAULT_POLICY, require_dashboard_approval: false });
    }
  });

  it('lets only owners and admins use an approval when the project says so', async () => {
    const policy = { ...DEFAULT_POLICY, require_dashboard_approval: true, dashboard_approvers: 'admins' as const };
    const provider = new MockProvider(), audit = new PostgresAuditStore(principal());
    const apply = vi.spyOn(provider, 'applyWrite');
    try {
      await savePolicy(policy);
      // A page from before this setting saves a policy without it.
      await savePolicy({ ...DEFAULT_POLICY, require_dashboard_approval: true });
      expect((await getOrganizationPolicy(projects[0]!)).dashboard_approvers).toBe('admins');
      const { pendingOperationId } = await new PolicyEngine(policy, store(), audit).validate(provider, op);
      // The member's runtime may still hold the policy from before the change.
      const as = (role: 'member' | 'admin', current: typeof DEFAULT_POLICY) =>
        new PolicyEngine(current, new PostgresPendingStore({ ...principal(), role }, pendingOperationId), audit, { dashboardOperationId: pendingOperationId }).apply(provider, op, pendingOperationId);
      await expect(as('member', { ...DEFAULT_POLICY, require_dashboard_approval: true })).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
      expect(apply).not.toHaveBeenCalled();
      expect(await store().get(pendingOperationId)).toBeDefined();
      await as('admin', policy);
      expect(apply).toHaveBeenCalledOnce();
    } finally {
      await savePolicy({ ...DEFAULT_POLICY, require_dashboard_approval: false, dashboard_approvers: 'members' });
    }
  });

  it('checks expiry after waiting for an existing row lock', async () => {
    const value = pending(); await store().put(value);
    // Expiry and the wait both use the database clock. It can differ from the clock of this process.
    await db()`update public.pending_operations set expires_at = clock_timestamp() + interval '1 second' where id = ${value.id}`;
    let release!: () => void, locked!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), acquired = new Promise<void>(resolve => { locked = resolve; });
    const blocker = db().begin(async sql => { await sql`select id from public.pending_operations where id = ${value.id} for update`; locked(); await gate; });
    await acquired;
    const claim = store().consume(value.id, value.opHash);
    try { await db()`select pg_sleep(1.1)`; }
    finally { release(); await blocker; }
    expect(await claim).toBe(false); expect(await store().get(value.id)).toBeDefined();
  });

  it('allows one MCP apply across concurrent requests and records its start before success', async () => {
    const audit = new PostgresAuditStore(principal()), engine = new PolicyEngine(DEFAULT_POLICY, store(), audit), runtime = await createMockContext({ engine });
    const provider = runtime.ctx.providers.get('mock') as MockProvider, server = createMcpServer({ runtime }), client = new Client({ name: 'atomic-policy-fixture', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair(); await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const input = { account_id: op.accountId, ...op.payload }, preview = await client.callTool({ name: op.tool, arguments: input });
      const id = (preview.structuredContent as { pending_operation_id: string }).pending_operation_id;
      const original = provider.previewWrite.bind(provider); let arrived = 0, release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      vi.spyOn(provider, 'previewWrite').mockImplementation(async (...args) => { const result = await original(...args); if (++arrived === 4) release(); await gate; return result; });
      const apply = vi.spyOn(provider, 'applyWrite');
      const responses = await Promise.all(Array.from({ length: 4 }, () => client.callTool({ name: op.tool, arguments: { ...input, pending_operation_id: id } })));
      expect(responses.filter(value => !value.isError)).toHaveLength(1); expect(responses.filter(value => value.isError)).toHaveLength(3); expect(apply).toHaveBeenCalledOnce();
      const rows = await db()<Array<{ event: string; details: Record<string, unknown> }>>`select event, details from public.audit_events where organization_id = ${projects[0]!} and pending_id = ${id} order by id`;
      expect(rows.map(value => value.event)).toEqual(['validated', 'note', 'applied']); expect(rows[1]!.details).toMatchObject({ phase: 'apply_started' });
      const replay = await client.callTool({ name: op.tool, arguments: { ...input, pending_operation_id: id } });
      expect(replay.isError).toBe(true);
      expect(replay.content).toEqual([expect.objectContaining({ text: expect.stringContaining('"apply_result_recorded": true') })]);
      expect(apply).toHaveBeenCalledOnce();
    } finally { await Promise.allSettled([client.close(), server.close()]); }
  });

  it('tells a card why the platform refused its change, and lists the refusal as rejected', async () => {
    const provider = new MockProvider(), engine = new PolicyEngine(DEFAULT_POLICY, store(), new PostgresAuditStore(principal()));
    const { pendingOperationId } = await engine.validate(provider, op);
    vi.spyOn(provider, 'applyWrite').mockImplementation(async () => { trackWriteRequest()(['END_TIME_CANNOT_BE_MODIFIED']); throw new AdportError('PROVIDER_ERROR', 'Private native message'); });
    await expect(engine.apply(provider, op, pendingOperationId)).rejects.toMatchObject({ details: { apply_state: 'REFUSED' } });
    expect(await readApprovalState(principal(), pendingOperationId)).toEqual({ state: 'used', outcome: 'REFUSED', reason: 'End time cannot be modified' });
    const [row] = await db()<Array<{ event: string; summary: string }>>`select event, summary from public.audit_events where organization_id = ${projects[0]!} and pending_id = ${pendingOperationId} order by id desc limit 1`;
    expect(row).toMatchObject({ event: 'rejected', summary: expect.stringContaining('The platform refused this change: End time cannot be modified. Nothing was changed.') });
    expect(JSON.stringify(row)).not.toContain('Private native message');
  });

  it('does not take one refused change for the result of its whole set', async () => {
    const value = pending(); await store().put(value); await store().consume(value.id, value.opHash);
    await new PostgresAuditStore(principal()).append({ event: 'rejected', provider: 'mock', tool: op.tool, accountId: op.accountId, pendingId: value.id, summary: 'Change 1 of 2', details: { phase: 'apply_failed', outcome: 'REFUSED', reason: 'Too low', change: 1, changes: 2 } });
    expect(await store().state(value.id)).toEqual({ state: 'used' });
  });

  it('keeps failed native readback approvals consumed across new runtimes and audits safe diagnostics', async () => {
    const provider = new MockProvider(), audit = new PostgresAuditStore(principal()), engine = new PolicyEngine(DEFAULT_POLICY, store(), audit), original = provider.applyWrite.bind(provider);
    const { pendingOperationId } = await engine.validate(provider, op);
    const apply = vi.spyOn(provider, 'applyWrite').mockImplementation(async (...args) => { await original(...args); throw new AdportError('PROVIDER_ERROR', 'Private native message', { resource_ids: ['c1'], upload_url: 'private-capability' }); });
    await expect(engine.apply(provider, op, pendingOperationId)).rejects.toMatchObject({ details: { approval_consumed: true, apply_state: 'UNCONFIRMED' } });
    const next = new PolicyEngine(DEFAULT_POLICY, store(), new PostgresAuditStore(principal()));
    await expect(next.apply(provider, op, pendingOperationId)).rejects.toMatchObject({ code: 'PENDING_NOT_FOUND', details: { approval_consumed: true } }); expect(apply).toHaveBeenCalledOnce();
    const rows = await db()<Array<{ event: string; summary: string; details: Record<string, unknown> }>>`select event, summary, details from public.audit_events where organization_id = ${projects[0]!} and pending_id = ${pendingOperationId} order by id`;
    expect(rows.map(value => value.event)).toEqual(['validated', 'note', 'note']); expect(rows.at(-1)!.details).toMatchObject({ phase: 'apply_failed', outcome: 'UNCONFIRMED', resourceIds: ['c1'] }); expect(JSON.stringify(rows)).not.toMatch(/Private native message|private-capability/);
  });
});
