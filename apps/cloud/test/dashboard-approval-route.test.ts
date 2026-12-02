import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY, PolicyEngine, type PendingOperation, type PendingOperationStore } from '@adport/core';
import { createMockContext, MockProvider } from '../../../packages/core/test/fixtures/mock-provider.js';
import { POST } from '@/app/api/approvals/[id]/route';
import type { TenantPrincipal } from '@/lib/cloud/types';

const mocks = vi.hoisted(() => ({ session: vi.fn(), get: vi.fn(), runtime: vi.fn() }));
vi.mock('@/lib/cloud/auth', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/cloud/repository', () => ({
  enforceRateLimit: async () => true,
  PostgresPendingStore: class { get = mocks.get; },
}));
vi.mock('@/lib/cloud/runtime', () => ({ createTenantRuntime: mocks.runtime }));

const origin = 'https://app.adport.test';
const projectId = '11111111-1111-4111-8111-111111111111';
const user = { organizationId: projectId, userId: 'signed-in-user', role: 'member', scopes: ['tools:write'] };
const policy = { ...DEFAULT_POLICY, require_dashboard_approval: true };
const tool = 'mock_set_budget';
const args = { account_id: 'mock-1', campaign_id: 'c1', daily_budget_micros: 12_000_000 };
const request = (id: string, headers: HeadersInit = { origin }) => POST(
  new Request(`${origin}/api/approvals/${id}?projectId=${projectId}`, { method: 'POST', headers }),
  { params: Promise.resolve({ id }) },
);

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
  const dashboardUrl = `${origin}/dashboard/approvals?projectId=${projectId}`;
  const agent = await createMockContext({ engine: new PolicyEngine(policy, store, agentAudit, { dashboardUrl }) });
  const apply = vi.spyOn(MockProvider.prototype, 'applyWrite');
  mocks.runtime.mockImplementation(async (_principal: TenantPrincipal, { dashboardOperationId }: { dashboardOperationId: string }) =>
    createMockContext({ engine: new PolicyEngine(policy, store, dashboardAudit, { dashboardOperationId }) }));
  try {
    const proposal = await agent.registry.call(tool, args, agent.ctx) as { pending_operation_id: string; dashboard_approval_url: string };
    const id = proposal.pending_operation_id;
    expect(proposal.dashboard_approval_url).toBe(`${dashboardUrl}#ticket-${id}`);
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
