import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY, type Policy } from '@adport/core';
import { POST } from '@/app/api/dashboard/findings/route';
const mocks = vi.hoisted(() => ({ session: vi.fn(), runtime: vi.fn(), call: vi.fn(), finding: vi.fn() }));
vi.mock('@/lib/env', () => ({ env: () => ({ ADPORT_CLOUD_BASE_URL: 'https://app.adport.test' }) }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/runtime/runtime', () => ({ createTenantRuntime: mocks.runtime }));
vi.mock('@/lib/repository', () => ({ enforceRateLimit: async () => true, PostgresFindingsStore: class { get = mocks.finding; } }));
const project = '11111111-1111-4111-8111-111111111111';
const pending = '22222222-2222-4222-8222-222222222222';
const principal = { userId: 'owner', role: 'owner', organizationId: project, scopes: ['tools:write'] };
const finding = { id: 'test', updatedAt: '2026-12-01T00:00:00.000Z' };
const pause = { tool: 'google_set_campaign_status', input: { account_id: '1', campaign_id: '2', status: 'PAUSED' } };
const request = (body: object, origin = 'https://app.adport.test') => POST(new Request('https://app.adport.test/api/dashboard/findings?projectId=' + project, {
  method: 'POST', headers: { origin }, body: JSON.stringify(body),
}));
const runtime = (policy: Policy = DEFAULT_POLICY) => ({ registry: { call: mocks.call }, ctx: { engine: { policy }, providers: { get: () => ({ standardActions: () => ({ pauseCampaign: () => pause }) }) } } });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue(principal);
  mocks.finding.mockResolvedValue({ ...finding, status: 'open', provider: 'google', entity: { level: 'campaign', id: '2' }, accountId: '1', proposedAction: pause });
  mocks.runtime.mockResolvedValue(runtime());
});
it('rejects foreign origins, cross-project sessions, viewers, stale decisions and arbitrary payloads', async () => {
  const body = { ...finding, action: 'preview' };
  expect((await request(body, 'https://other.test')).status).toBe(403);
  for (const override of [{ role: 'viewer' }, { organizationId: 'other' }, { scopes: [] }]) {
    mocks.session.mockResolvedValueOnce({ ...principal, ...override });
    expect((await request(body)).status).toBe(403);
  }
  expect((await request({ ...body, pending })).status).toBe(400);
  expect((await request({ ...body, action: 'apply' })).status).toBe(400);
  expect((await request({ ...body, updatedAt: '2026-01-01T00:00:00Z' })).status).toBe(409);
  expect(mocks.call).not.toHaveBeenCalled();
});
it('requests only a preview until an explicit second call carries the approval ID', async () => {
  mocks.call.mockResolvedValueOnce({ result: { status: 'pending_validation', pending_operation_id: pending, preview: { summary: 'Pause', changes: [], coercions: [] } } });
  expect((await (await request({ ...finding, action: 'preview' })).json()).preview.pending).toBe(pending);
  expect(mocks.call).toHaveBeenCalledWith('recommendation_apply', { finding_id: 'test' }, expect.anything());
  mocks.call.mockResolvedValueOnce({ result: { status: 'applied', applied: true } });
  expect((await request({ ...finding, action: 'apply', pending })).status).toBe(200);
  expect(mocks.runtime).toHaveBeenLastCalledWith(principal, { surface: 'dashboard', dashboardOperationId: pending });
  expect(mocks.call).toHaveBeenLastCalledWith('recommendation_apply', { finding_id: 'test', pending_operation_id: pending }, expect.anything());
});
it('lets a member preview but not apply when only admins approve', async () => {
  mocks.runtime.mockResolvedValue(runtime({ ...DEFAULT_POLICY, dashboard_approvers: 'admins' }));
  mocks.call.mockResolvedValue({ result: { status: 'pending_validation', pending_operation_id: pending, preview: { summary: 'Pause', changes: [], coercions: [] } } });
  expect((await (await request({ ...finding, action: 'preview' })).json()).preview.approvable).toBe(true);
  mocks.session.mockResolvedValue({ ...principal, role: 'member' });
  expect((await (await request({ ...finding, action: 'preview' })).json()).preview.approvable).toBe(false);
  mocks.call.mockClear();
  expect((await request({ ...finding, action: 'apply', pending })).status).toBe(403);
  expect(mocks.call).not.toHaveBeenCalled();
});
it.each([
  [[], 'Accounts evaluated: 2. Findings from this run: 1.'],
  [[{ provider: 'meta', message: 'private' }, { provider: 'meta', message: 'private' }], 'Accounts evaluated: 2. Findings from this run: 1. Could not be checked completely: Meta Ads. Check these connections and run the audit again.'],
  [[{ provider: 'google', message: 'Account 3 could not be read. private', missing: 'Account 3 could not be read.' }], 'Accounts evaluated: 2. Findings from this run: 1. Account 3 could not be read.'],
])('says what an audit could not read: %j', async (errors, message) => {
  mocks.call.mockResolvedValueOnce({ evaluatedAccounts: 2, findings: [{}], errors });
  expect(await (await request({ action: 'audit' })).json()).toEqual({ message });
});
