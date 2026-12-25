import { beforeEach, expect, it, vi } from 'vitest';
import { AdportError, DEFAULT_POLICY, PolicyEngine, trackWriteRequest, type PendingOperation, type PendingOperationStore } from '@adport/core';
import { createMockContext, MockProvider } from '../../../packages/core/test/fixtures/mock-provider.js';
import { DELETE, POST } from '@/app/api/approvals/[id]/route';
import type { TenantPrincipal } from '@/lib/types';

const mocks = vi.hoisted(() => ({ session: vi.fn(), get: vi.fn(), runtime: vi.fn(), decline: vi.fn(), policy: vi.fn() }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/repository', () => ({
  enforceRateLimit: async () => true,
  getOrganizationPolicy: mocks.policy,
  PostgresPendingStore: class { get = mocks.get; decline = mocks.decline; },
}));
vi.mock('@/lib/runtime/runtime', () => ({ createTenantRuntime: mocks.runtime }));

const origin = 'https://app.adport.test';
const projectId = '11111111-1111-4111-8111-111111111111';
const user = { organizationId: projectId, userId: 'signed-in-user', role: 'member', scopes: ['tools:write'] };
const policy = { ...DEFAULT_POLICY, require_dashboard_approval: true };
const tool = 'mock_set_budget';
const args = { account_id: 'mock-1', campaign_id: 'c1', daily_budget_micros: 12_000_000 };
const send = (handler: typeof POST, method: string) => (id: string, headers: HeadersInit = { origin }) => handler(
  new Request(`${origin}/api/approvals/${id}?projectId=${projectId}`, { method, headers }),
  { params: Promise.resolve({ id }) },
);
const request = send(POST, 'POST'), decline = send(DELETE, 'DELETE');

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue(user);
});

it('applies only the stored operation through the dashboard and attributes the write to the approver', async () => {
  const approvals = new Map<string, PendingOperation>();
  const store: PendingOperationStore = {
    async put(operation) { approvals.set(operation.id, operation); },
    async get(id) { return approvals.get(id); },
    async sweep() {},
    async delete(id) { approvals.delete(id); },
    async consume(id, hash) { return approvals.get(id)?.opHash === hash && approvals.delete(id); },
  };
  mocks.get.mockImplementation((id: string) => store.get(id));
  const agentAudit = { append: vi.fn() };
  const dashboardAudit = { append: vi.fn() };
  const dashboardUrl = (id: string) => `${origin}/approvals/${id}?projectId=${projectId}`;
  const agent = await createMockContext({ engine: new PolicyEngine(policy, store, agentAudit, { dashboardUrl }) });
  const apply = vi.spyOn(MockProvider.prototype, 'applyWrite');
  mocks.runtime.mockImplementation(async (_principal: TenantPrincipal, { dashboardOperationId }: { dashboardOperationId: string }) =>
    createMockContext({ engine: new PolicyEngine(policy, store, dashboardAudit, { dashboardOperationId }) }));
  try {
    const proposal = await agent.registry.call(tool, args, agent.ctx) as { pending_operation_id: string; dashboard_approval_url: string };
    const id = proposal.pending_operation_id;
    expect(proposal.dashboard_approval_url).toBe(dashboardUrl(id));
    await expect(agent.registry.call(tool, { ...args, pending_operation_id: id }, agent.ctx))
      .rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    expect(apply).not.toHaveBeenCalled();
    expect((await request(id, { origin, authorization: 'Bearer agent' })).status).toBe(403);
    expect((await request(id, { origin: 'https://foreign.test' })).status).toBe(403);
    expect(mocks.session).not.toHaveBeenCalled();

    mocks.session.mockResolvedValueOnce({ ...user, role: 'viewer' });
    expect((await request(id)).status).toBe(403);
    mocks.session.mockResolvedValueOnce({ ...user, scopes: [] });
    expect((await request(id)).status).toBe(403);
    expect(mocks.runtime).not.toHaveBeenCalled();

    const response = await request(id);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'applied' });
    expect(mocks.runtime).toHaveBeenCalledExactlyOnceWith(user, { surface: 'dashboard', dashboardOperationId: id });
    expect(apply).toHaveBeenCalledOnce();
    expect(apply.mock.calls[0]?.[0].payload).toEqual({ campaign_id: 'c1', daily_budget_micros: 12_000_000 });
    expect(dashboardAudit.append).toHaveBeenLastCalledWith(expect.objectContaining({ event: 'applied', pendingId: id }));
    expect((await request(id)).status).toBe(409);
    expect(apply).toHaveBeenCalledOnce();
  } finally {
    apply.mockRestore();
  }
});

it('lets only owners and admins approve when the project says so, without using up the approval', async () => {
  const adminsOnly = { ...policy, dashboard_approvers: 'admins' as const };
  const approvals = new Map<string, PendingOperation>();
  const consume = vi.fn(async (id: string, hash: string) => approvals.get(id)?.opHash === hash && approvals.delete(id));
  const store: PendingOperationStore = {
    async put(operation) { approvals.set(operation.id, operation); },
    async get(id) { return approvals.get(id); },
    async sweep() {},
    async delete(id) { approvals.delete(id); },
    consume,
  };
  mocks.get.mockImplementation((id: string) => store.get(id));
  const audit = { append: vi.fn() };
  const agent = await createMockContext({ engine: new PolicyEngine(adminsOnly, store, audit) });
  mocks.runtime.mockImplementation(async (_principal: TenantPrincipal, { dashboardOperationId }: { dashboardOperationId: string }) =>
    createMockContext({ engine: new PolicyEngine(adminsOnly, store, audit, { dashboardOperationId }) }));
  const { pending_operation_id: id } = await agent.registry.call(tool, args, agent.ctx) as { pending_operation_id: string };

  const refused = await request(id);
  expect(refused.status).toBe(403);
  expect(JSON.stringify(await refused.json())).toContain('A project owner or admin can approve this change.');
  expect(consume).not.toHaveBeenCalled();

  mocks.session.mockResolvedValueOnce({ ...user, role: 'admin' });
  expect((await request(id)).status).toBe(200);
  expect(consume).toHaveBeenCalledOnce();
});

it.each([
  ['the platform refused the change', () => { trackWriteRequest()(['BUDGET_TOO_LOW']); }, 'Not applied. The platform refused this change: Budget too low. Nothing was changed. Request a new preview to try again.'],
  ['the result is unknown', () => { trackWriteRequest(); }, 'This approval was used. Check the audit history and provider before requesting another preview.'],
])('tells the approver when %s', async (_name, send, message) => {
  const approvals = new Map<string, PendingOperation>();
  const store: PendingOperationStore = {
    async put(operation) { approvals.set(operation.id, operation); }, async get(id) { return approvals.get(id); }, async sweep() {},
    async delete(id) { approvals.delete(id); }, async consume(id) { return approvals.delete(id); },
  };
  mocks.get.mockImplementation((id: string) => store.get(id));
  const context = (id?: string) => createMockContext({ engine: new PolicyEngine(policy, store, { append: vi.fn() }, { dashboardUrl: value => value, dashboardOperationId: id }) });
  mocks.runtime.mockImplementation(async (_principal: TenantPrincipal, { dashboardOperationId }: { dashboardOperationId: string }) => context(dashboardOperationId));
  const agent = await context(), { pending_operation_id: id } = await agent.registry.call(tool, args, agent.ctx) as { pending_operation_id: string };
  const apply = vi.spyOn(MockProvider.prototype, 'applyWrite').mockImplementation(async () => { send(); throw new AdportError('PROVIDER_ERROR', 'private platform message'); });
  try {
    const response = await request(id);
    expect(response.status).toBe(409); expect(await response.json()).toEqual({ error: message });
  } finally { apply.mockRestore(); }
});

/** Previews live here, so that the assistant and the dashboard share them. */
function memoryStore() {
  const approvals = new Map<string, PendingOperation>();
  const store: PendingOperationStore = {
    async put(operation) { approvals.set(operation.id, operation); }, async get(id) { return approvals.get(id); }, async sweep() {},
    async delete(id) { approvals.delete(id); }, async consume(id, hash) { return approvals.get(id)?.opHash === hash && approvals.delete(id); },
  };
  mocks.get.mockImplementation((id: string) => store.get(id));
  return { approvals, store };
}

it('lets a member approve in Adport when the project also allows it in the assistant, and only once', async () => {
  const { store } = memoryStore(), audit = { append: vi.fn() };
  const agent = await createMockContext({ engine: new PolicyEngine(DEFAULT_POLICY, store, audit) });
  mocks.runtime.mockImplementation(async (_principal: TenantPrincipal, { dashboardOperationId }: { dashboardOperationId: string }) =>
    createMockContext({ engine: new PolicyEngine(DEFAULT_POLICY, store, audit, { dashboardOperationId }) }));
  const apply = vi.spyOn(MockProvider.prototype, 'applyWrite');
  try {
    const preview = await agent.registry.call(tool, args, agent.ctx) as { pending_operation_id: string; dashboard_approval_url?: string };
    // The assistant may still confirm, so it is not sent to the dashboard.
    expect(preview.dashboard_approval_url).toBeUndefined();
    mocks.session.mockResolvedValueOnce({ ...user, role: 'viewer' });
    expect((await request(preview.pending_operation_id)).status).toBe(403);
    expect(await (await request(preview.pending_operation_id)).json()).toEqual({ status: 'applied' });
    await expect(agent.registry.call(tool, { ...args, pending_operation_id: preview.pending_operation_id }, agent.ctx)).rejects.toMatchObject({ code: 'PENDING_NOT_FOUND' });
    expect(apply).toHaveBeenCalledOnce();
  } finally { apply.mockRestore(); }
});

it('declines without reaching the platform, for the same people who may approve', async () => {
  const { store } = memoryStore(), agent = await createMockContext({ engine: new PolicyEngine(DEFAULT_POLICY, store, { append: vi.fn() }) });
  const { pending_operation_id: id } = await agent.registry.call(tool, args, agent.ctx) as { pending_operation_id: string };
  mocks.decline.mockResolvedValue(true);
  mocks.policy.mockResolvedValue({ ...DEFAULT_POLICY, dashboard_approvers: 'admins' });
  expect((await decline(id, { origin, authorization: 'Bearer agent' })).status).toBe(403);
  expect((await decline(id, { origin: 'https://foreign.test' })).status).toBe(403);
  mocks.session.mockResolvedValueOnce({ ...user, role: 'viewer' });
  expect((await decline(id)).status).toBe(403);
  expect(await (await decline(id)).json()).toEqual({ error: 'A project owner or admin can approve this change.' });
  expect(mocks.decline).not.toHaveBeenCalled();

  mocks.policy.mockResolvedValue(DEFAULT_POLICY);
  expect(await (await decline(id)).json()).toEqual({ status: 'declined' });
  expect(mocks.decline).toHaveBeenCalledExactlyOnceWith(id);
  mocks.decline.mockResolvedValue(false);
  expect((await decline(id)).status).toBe(409);
  expect(mocks.runtime).not.toHaveBeenCalled();
});

it('leaves catalog access to the page that prepared it', async () => {
  mocks.get.mockResolvedValue({ expiresAt: new Date(Date.now() + 60_000).toISOString(), op: { provider: 'tiktok', tool: 'tiktok_set_catalog_access', accountId: '123', kind: 'update', payload: {} } });
  for (const response of [await request(projectId), await decline(projectId)]) {
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Confirm this change on the Accounts page, where it was prepared.' });
  }
  expect(mocks.runtime).not.toHaveBeenCalled();
  expect(mocks.decline).not.toHaveBeenCalled();
});
