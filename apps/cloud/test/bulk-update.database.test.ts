import { AdportError, trackWriteRequest, type WriteOperation } from '@adport/core';
import { GoogleAdsProvider } from '@adport/provider-google';
import { MetaAdsProvider } from '@adport/provider-meta';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/principal', async original => ({ ...await original<object>(), sessionPrincipal: session }));

import { projectRules, saveRules } from '@/lib/brief/store';
import { POST as select } from '@/app/api/approvals/selection/route';
import { POST as approve } from '@/app/api/approvals/[id]/route';
import { closeDbForTests, db } from '@/lib/db';
import { admin, createTestUser, describeDatabase } from './fixtures/supabase';
import { env, resetEnvForTests } from '@/lib/env';
import { createProject } from '@/lib/organizations/workspaces';
import { listPendingOperations, getOrganizationPolicy, resolveMembership } from '@/lib/repository';
import { connectProvider } from './connect-provider';
import { listAuditEventPage } from '@/lib/runtime/audit-history';
import { createTenantRuntime } from '@/lib/runtime/runtime';

const TOOL = 'campaigns_bulk_update';
type Preview = { pending_operation_id: string; dashboard_approval_url?: string; preview: { summary: string; items: Array<{ provider: string; accountId: string }> } };

describeDatabase('bulk campaign changes in a hosted project', () => {
  let user = '', project = '';
  const writes: Array<[string, string, string]> = [];
  let failing = '', refusing = false;
  const principal = () => ({ organizationId: project, userId: user, role: 'owner' as const, scopes: ['tools:read', 'tools:write'] });
  const assistant = () => createTenantRuntime(principal(), { surface: 'mcp', catalog: { profile: 'standard', providers: ['google', 'meta'] } });
  const changes = [
    { provider: 'google', account_id: '111-111-1111', level: 'campaign', id: '1', daily_budget: 11 },
    { provider: 'google', account_id: '1111111111', level: 'campaign', id: '2', status: 'paused' },
    { provider: 'meta', account_id: '222', level: 'ad_group', id: '3', status: 'paused' },
  ];

  beforeAll(async () => {
    vi.stubEnv('GOOGLE_ADS_CLIENT_ID', 'fixture-client'); vi.stubEnv('GOOGLE_ADS_CLIENT_SECRET', 'fixture-secret');
    resetEnvForTests();
    vi.stubGlobal('fetch', new Proxy(fetch, { apply(target, self, args: Parameters<typeof fetch>) {
      if (!String(args[0] instanceof Request ? args[0].url : args[0]).startsWith(process.env.NEXT_PUBLIC_SUPABASE_URL!)) throw new Error('Unexpected provider request');
      return Reflect.apply(target, self, args) as unknown;
    } }));
    user = (await createTestUser('bulk')).id;
    const company = (await resolveMembership(user)).organizationId;
    await db()`update public.organization_subscriptions set plan = 'growth', status = 'active' where organization_id = ${company}`;
    project = await createProject(user, company, 'Bulk project');
    session.mockImplementation(async () => principal());
    for (const [provider, accounts] of [['google', [['1111111111', true], ['9999999999', false]]], ['meta', [['act_222', true]]]] as const) {
      const connection = await connectProvider({ organizationId: project, userId: user, provider,
        credential: provider === 'google' ? { refreshToken: 'local-test-only' } : { accessToken: 'local-test-only' } } as Parameters<typeof connectProvider>[0]);
      for (const [id, enabled] of accounts) await db()`insert into public.organization_ad_accounts (organization_id, connection_id, provider, account_id, name, currency, enabled)
        values (${project}, ${connection}, ${provider}, ${id}, ${`${provider} account`}, ${provider === 'google' ? 'EUR' : 'USD'}, ${enabled})`;
    }
    for (const provider of [GoogleAdsProvider, MetaAdsProvider]) {
      vi.spyOn(provider.prototype, 'previewWrite').mockImplementation(async (op: WriteOperation) => ({ summary: `Change ${op.tool}`, coercions: [], serverValidated: true,
        changes: ['~ status'], budgetDeltas: typeof op.payload.daily_budget_micros === 'number' ? [{ target: '"Brand" daily budget', fromMicros: 10_000_000, toMicros: op.payload.daily_budget_micros }] : [] }));
      vi.spyOn(provider.prototype, 'applyWrite').mockImplementation(async (op: WriteOperation) => {
        const id = String(op.payload.campaign_id ?? op.payload.ad_set_id);
        writes.push([op.provider, op.tool, id]);
        if (refusing && id === failing) trackWriteRequest()(['CAMPAIGN_REMOVED']);
        if (id === failing) throw new AdportError('PROVIDER_ERROR', 'Fixture refusal');
        return { applied: true, resourceIds: [id] };
      });
    }
  }, 60_000);
  beforeEach(async () => {
    writes.length = 0; failing = ''; refusing = false;
    await db()`delete from public.audit_events where organization_id = ${project}`;
    await db()`update public.organization_settings set policy = policy - 'require_dashboard_approval' where organization_id = ${project}`;
  });
  afterAll(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); if (user) await admin.auth.admin.deleteUser(user); await closeDbForTests(); });

  it('previews, applies once and records one history entry for the set', async () => {
    const runtime = await assistant();
    const preview = await runtime.registry.call(TOOL, { changes }, runtime.ctx) as Preview;
    expect(preview.preview.items.map(item => [item.provider, item.accountId])).toEqual([['google', '111-111-1111'], ['google', '1111111111'], ['meta', '222']]);
    expect(writes).toEqual([]);
    failing = '2';
    const applied = await runtime.registry.call(TOOL, { changes, pending_operation_id: preview.pending_operation_id }, runtime.ctx);
    expect(applied).toMatchObject({ status: 'applied', result: { details: { counts: { applied: 2, failed: 1, not_attempted: 0 } } } });
    expect(writes).toHaveLength(3);
    await expect(runtime.registry.call(TOOL, { changes, pending_operation_id: preview.pending_operation_id }, runtime.ctx))
      .rejects.toMatchObject({ code: 'PENDING_NOT_FOUND', details: { approval_consumed: true, apply_result_recorded: true } });
    expect(writes).toHaveLength(3);

    const history = await listAuditEventPage(project, 'all');
    expect(history.rows).toHaveLength(1);
    expect(history.rows[0]).toMatchObject({ event: 'applied', provider: 'multiple', accountId: 'multiple', summary: expect.stringContaining('2 of 3 changes applied') });
    expect(history.rows[0]!.steps!.map(step => [step.event, step.phase])).toEqual([['validated', null], ['note', 'apply_started'], ['note', 'apply_failed'], ['applied', null]]);
    expect((await listAuditEventPage(project, 'applied')).rows).toHaveLength(1);
    expect((await listAuditEventPage(project, 'unconfirmed')).rows).toMatchObject([{ provider: 'google', accountId: '1111111111' }]);
  });

  it('lists a change the platform refused as rejected instead of unconfirmed', async () => {
    const runtime = await assistant(), preview = await runtime.registry.call(TOOL, { changes }, runtime.ctx) as Preview;
    failing = '2'; refusing = true;
    expect(await runtime.registry.call(TOOL, { changes, pending_operation_id: preview.pending_operation_id }, runtime.ctx))
      .toMatchObject({ status: 'applied', result: { details: { counts: { applied: 2, refused: 1, failed: 0 } } } });
    expect((await listAuditEventPage(project, 'unconfirmed')).rows).toHaveLength(0);
    expect((await listAuditEventPage(project, 'rejected')).rows).toMatchObject([{ accountId: '1111111111', summary: expect.stringContaining('Campaign removed') }]);
    expect((await listAuditEventPage(project, 'all')).rows).toMatchObject([{ event: 'applied', provider: 'multiple' }]);
  });

  it('refuses the whole set when one change targets an account that is not enabled', async () => {
    const runtime = await assistant();
    await expect(runtime.registry.call(TOOL, { changes: [...changes, { provider: 'google', account_id: '9999999999', level: 'campaign', id: '4', status: 'paused' }] }, runtime.ctx))
      .rejects.toMatchObject({ code: 'POLICY_VIOLATION', message: expect.stringContaining('Change 4 (campaign 4): Account 9999999999 is not active') });
    expect(GoogleAdsProvider.prototype.previewWrite).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('waits for the dashboard when the project requires it and applies the reviewed set there', async () => {
    await db()`insert into public.organization_settings (organization_id, policy) values (${project}, '{"require_dashboard_approval":true}'::jsonb)
      on conflict (organization_id) do update set policy = excluded.policy`;
    const runtime = await assistant();
    const preview = await runtime.registry.call(TOOL, { changes }, runtime.ctx) as Preview, id = preview.pending_operation_id;
    expect(preview.dashboard_approval_url).toContain(`/approvals/${id}`);
    await expect(runtime.registry.call(TOOL, { changes, pending_operation_id: id }, runtime.ctx)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    const [listed] = await listPendingOperations(project, 1, { policy: await getOrganizationPolicy(project), pendingId: id });
    expect(listed).toMatchObject({ provider: 'multiple', dashboardApproval: 'ready', operation: { tool: TOOL, accountId: 'multiple' }, preview: { items: [{}, {}, {}] } });
    // The approval names every account it touches, also when the assistant leaves out Meta's prefix.
    expect(listed!.accounts).toEqual({ 'google:1111111111': { name: 'google account', currency: 'EUR' }, 'meta:222': { name: 'meta account', currency: 'USD' } });
    const response = await approve(new Request(`${env().ADPORT_CLOUD_BASE_URL}/api/approvals/${id}?projectId=${project}`, { method: 'POST', headers: { origin: new URL(env().ADPORT_CLOUD_BASE_URL).origin } }),
      { params: Promise.resolve({ id }) });
    expect(await response.json()).toEqual({ status: 'applied' });
    expect(writes.map(([provider, , target]) => [provider, target]).sort()).toEqual([['google', '1'], ['google', '2'], ['meta', '3']]);
  });

  const submit = (pendingIds: string[], requestId = crypto.randomUUID()) => select(new Request(`${env().ADPORT_CLOUD_BASE_URL}/api/approvals/selection`, {
    method: 'POST', headers: { origin: new URL(env().ADPORT_CLOUD_BASE_URL).origin }, body: JSON.stringify({ projectId: project, requestId, pendingIds }),
  }));
  async function drafts() {
    const runtime = await assistant();
    return Promise.all(['google', 'meta'].map(async (provider, i) => {
      const preview = await runtime.registry.call('campaign_set_status', { provider, account_id: i ? '222' : '1111111111', campaign_id: i ? '9' : '8', status: 'paused' }, runtime.ctx) as Preview;
      return preview.pending_operation_id;
    }));
  }
  it('claims individual previews once across providers, retaining partial outcomes on replay', async () => {
    const ids = await drafts(), requestId = crypto.randomUUID();
    failing = '9'; refusing = true;
    const receipt = { results: [{ id: ids[0], status: 'applied' }, { id: ids[1], status: 'refused' }] };
    expect(await (await submit(ids, requestId)).json()).toEqual(receipt);
    expect(await (await submit(ids, requestId)).json()).toEqual(receipt);
    expect((await submit(ids)).status).toBe(409);
    expect(writes.map(([p]) => p)).toEqual(['google', 'meta']);
  });
  it('leaves all previews untouched on conflict and does not accept duplicate IDs', async () => {
    const ids = await drafts();
    expect((await submit([ids[0]!, ids[0]!])).status).toBe(400);
    const next = await drafts();
    expect((await submit([ids[0]!, next[0]!])).status).toBe(409);
    expect(writes).toEqual([]);
    expect((await listPendingOperations(project)).map(row => row.id)).toEqual(expect.arrayContaining([...ids,...next]));
  });
  it('allows one of two concurrent selections to claim the same approvals', async () => {
    const ids = await drafts();
    const results = await Promise.all([submit(ids), submit(ids)]);
    expect(results.map(r => r.status).sort()).toEqual([200,409]);
    expect(writes).toHaveLength(2);
  });

  it('rejects viewers, bearer callers, foreign projects and tampered arguments before claiming', async () => {
    const ids = await drafts();
    session.mockResolvedValueOnce({ ...principal(), role: 'viewer' });
    expect((await submit(ids)).status).toBe(403);
    session.mockResolvedValueOnce({ ...principal(), organizationId: crypto.randomUUID() });
    expect((await submit(ids)).status).toBe(403);
    const request = (headers: Record<string, string>, fields = {}) => select(new Request(env().ADPORT_CLOUD_BASE_URL + '/api/approvals/selection', {
      method: 'POST', headers, body: JSON.stringify({ projectId: project, pendingIds: ids, requestId: crypto.randomUUID(), ...fields }),
    }));
    const origin = new URL(env().ADPORT_CLOUD_BASE_URL).origin;
    expect((await request({ origin, authorization: 'Bearer fixture' })).status).toBe(403);
    expect((await request({ origin: 'https://other.example' })).status).toBe(403);
    expect((await request({ origin }, { payload: {} })).status).toBe(400);
    expect(writes).toEqual([]);
    expect((await listPendingOperations(project)).map(row => row.id)).toEqual(expect.arrayContaining(ids));
  });

  it('does not dispatch the first plan if the second fails its provider recheck', async () => {
    const ids = await drafts();
    vi.mocked(MetaAdsProvider.prototype.previewWrite).mockRejectedValueOnce(new Error('Fixture recheck failed'));
    const response = await submit(ids);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('Change 2') });
    expect(writes).toEqual([]);
    expect((await listPendingOperations(project)).map(row => row.id)).toEqual(expect.arrayContaining(ids));
  });

  it('rolls back the first claim if another approval is declined while the providers recheck', async () => {
    const ids = await drafts();
    const last = [...ids].sort().at(-1)!;
    const read = vi.mocked(MetaAdsProvider.prototype.previewWrite), original = read.getMockImplementation()!;
    read.mockImplementationOnce(async (...args) => {
      await db()`update public.pending_operations set consumed_at = clock_timestamp() where id = ${last} and organization_id = ${project}`;
      return original(...args);
    });
    expect((await submit(ids)).status).toBe(409);
    expect(writes).toEqual([]);
    expect((await listPendingOperations(project)).map(row => row.id)).toContain(ids.find(id => id !== last));
  });

  it('keeps an uncertain increase reserved and never replays it', async () => {
    const { registry, ctx } = await assistant();
    const budget = await registry.call('campaign_set_budget', {
      provider: 'google', account_id: '1111111111', campaign_id: '55', daily_budget: 11,
    }, ctx) as Preview;
    const ids = [budget.pending_operation_id, (await drafts())[1]!];
    const requestId = crypto.randomUUID();
    failing = '55';
    const result = await (await submit(ids, requestId)).json();
    expect(result.results.map((row: { status: string }) => row.status)).toEqual(['unconfirmed', 'applied']);
    expect(await (await submit(ids, requestId)).json()).toEqual(result);
    expect(writes).toHaveLength(2);
    await saveRules(principal(), { revision: 0, budgets: [{ provider: 'google', currency: 'EUR', amount: 10000 }] });
    expect((await projectRules(project))!.recentChanges).toMatchObject([{ daily: 1 }]);
  });
});
