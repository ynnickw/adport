import postgres from 'postgres';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { DEFAULT_POLICY, PolicyEngine } from '@adport/core';
import { afterAll, expect, it } from 'vitest';
import { createMockContext } from '../../../packages/core/test/fixtures/mock-provider.js';
import { closeDbForTests, db } from '@/lib/db';
import { saveToolSelection } from '@/lib/assistants/tool-catalog';
import { createApiKey, listOrganizationAdAccounts, PostgresAuditStore, PostgresPendingStore, resolveMembership } from '@/lib/repository';

function percentile(values: number[], quantile: number) {
  const sorted = values.slice().sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * quantile) - 1]!);
}

afterAll(closeDbForTests);
it.skipIf(process.env.ADPORT_CAPACITY !== '1')('measures isolated concurrent project workloads', async () => {
  if (process.env.ADPORT_CI_INTEGRATION !== '1' || process.env.ADPORT_RUN_DATABASE_TESTS !== '1') throw new Error('Disposable integration only');
  const base = process.env.ADPORT_HTTP_TEST_BASE_URL!;
  for (const endpoint of [base, process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_DB_URL!]) {
    if (new URL(endpoint).hostname !== '127.0.0.1') throw new Error('Loopback required');
  }
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } });
  const tenants: Array<Awaited<ReturnType<typeof createMockContext>> & { organizationId: string; key: string }> = [];
  for (let index = 0; index < 10; index++) {
    const created = await admin.auth.admin.createUser({ email: randomUUID() + '@example.test', email_confirm: true });
    if (!created.data.user) throw new Error('Fixture creation failed');
    const userId = created.data.user.id;
    const { organizationId } = await resolveMembership(userId);
    const principal = { organizationId, userId, scopes: ['tools:read', 'tools:write'] };
    const key = await createApiKey({ organizationId, userId, name: 'Capacity fixture', scopes: ['tools:read'] });
    await saveToolSelection({ organizationId, userId, apiKeyId: key.id }, { profile: 'reporting', providers: ['google'] });
    const engine = new PolicyEngine(DEFAULT_POLICY, new PostgresPendingStore(principal), new PostgresAuditStore(principal));
    const runtime = await createMockContext({ engine });
    tenants.push({ organizationId, key: key.key, ...runtime });
  }
  for (const concurrency of [10, 50, 100, 250, 500]) {
    const outage = await createMockContext();
    outage.ctx.providers.get('mock').report = async () => { throw new Error('503 simulated outage'); };
    const start = performance.now();
    const samples = await Promise.all(Array.from({ length: concurrency }, async (_, i) => {
      const tenant = (i + Math.floor(i / 6)) % 3 === 0 ? 0 : 1 + (i + Math.floor(i / 9)) % 9;
      const { key, registry, ctx, organizationId } = tenants[tenant]!;
      const route = ['dashboard', 'discovery', 'report', 'preview', 'slow', 'outage'][i % 6]!;
      const begin = performance.now();
      let ok = false, queryMs = 0;
      try {
        const before = performance.now();
        await db()`select 1`;
        queryMs = performance.now() - before;
        if (route === 'dashboard') {
          ok = (await listOrganizationAdAccounts(organizationId)).length === 0;
        } else if (route === 'discovery') {
          const response = await fetch(base + '/mcp', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
            headers: { authorization: 'Bearer ' + key, accept: 'application/json, text/event-stream',
              'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25' },
            body: JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/list', params: {} }) });
          ok = response.ok && (await response.json()).result?.tools?.some((t: { name: string }) => t.name === 'report');
        } else if (route === 'preview') {
          const preview = await registry.call('mock_set_campaign_status', { account_id: 'mock-1', campaign_id: 'c1', status: 'PAUSED' }, ctx);
          ok = (preview as { status: string }).status === 'pending_validation';
        } else {
          if (route === 'slow') await wait(150);
          const runtime = route === 'outage' ? outage : { registry, ctx };
          const result = await runtime.registry.call('report', { provider: 'mock', account_ids: ['mock-1'], date_range: 'yesterday', level: 'campaign', continue_on_error: true }, runtime.ctx);
          ok = route === 'outage' ? (result as { errors: unknown[] }).errors.length === 1
            : (result as { rows: unknown[] }).rows.length > 0;
        }
      } catch { ok = false; }
      return { route, ok, tenant, queryMs, ms: performance.now() - begin };
    }));
    const elapsed = performance.now() - start;
    const failures = samples.filter(s => !s.ok).length;
    const timing = (values: number[]) => ({ p95: percentile(values, .95), p99: percentile(values, .99) });
    console.log(JSON.stringify({ concurrency, failures, perSecond: Math.round(concurrency * 1000 / elapsed),
      ms: timing(samples.map(s => s.ms)), queryMs: timing(samples.map(s => s.queryMs)),
      hotMs: timing(samples.filter(s => !s.tenant).map(s => s.ms)), otherMs: timing(samples.filter(s => s.tenant).map(s => s.ms)),
      routes: Object.fromEntries([...new Set(samples.map(s => s.route))].map(route => {
        const rows = samples.filter(s => s.route === route);
        return [route, { ...timing(rows.map(s => s.ms)), failures: rows.filter(s => !s.ok).length }];
      })) }));
    expect.soft(failures).toBe(0);
  }
}, 180_000);

it.skipIf(process.env.ADPORT_CAPACITY !== '1')('compares bounded clients through the disposable transaction pooler', async () => {
  if (process.env.ADPORT_CI_INTEGRATION !== '1' || !process.env.ADPORT_LOCAL_POOL) throw new Error('Disposable pooler required');
  const url = new URL(process.env.ADPORT_LOCAL_POOL);
  if (url.hostname !== '127.0.0.1' || url.port !== process.env.ADPORT_LOCAL_POOL_PORT) throw new Error('Unexpected pool endpoint');
  for (const max of [4, 10]) {
    const sql = postgres(url.href, { max, prepare: false, max_pipeline: 1, connect_timeout: 5, queue_timeout: 10 });
    const waits: number[] = [], durations: number[] = [];
    try {
      await sql`select 1`;
      const start = performance.now();
      await Promise.all(Array.from({ length: 32 }, async (_, worker) => {
        let iteration = 0;
        do {
          const begin = performance.now();
          const socket = await sql.reserve();
          waits.push(performance.now() - begin);
          try {
            const marker = worker + '-' + iteration++;
            await socket`begin`;
            await socket`select set_config('adport.fixture', ${marker}, true)`;
            const [row] = await socket`select current_setting('adport.fixture') as marker, pg_sleep(0.005)`;
            await socket`commit`;
            if (row?.marker !== marker) throw new Error('Transaction scope mismatch');
          } catch (error) {
            await socket`rollback`;
            throw error;
          } finally { socket.release(); }
          durations.push(performance.now() - begin);
        } while (performance.now() - start < 5000);
      }));
      console.log(JSON.stringify({ max, transactions: waits.length, perSecond: Math.round(waits.length * 1000 / (performance.now() - start)),
        queueP95: percentile(waits, .95), queueP99: percentile(waits, .99), transactionP95: percentile(durations, .95) }));
    } finally { await sql.end({ timeout: 2 }); }
  }
}, 60_000);
