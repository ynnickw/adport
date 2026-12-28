import { AdportError, ToolRegistry, defineTool, type AdportRuntime } from '@adport/core';
import { z } from 'zod';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TenantPrincipal } from '@/lib/types';

const mocks = vi.hoisted(() => ({ capture: vi.fn(), sql: vi.fn(), principal: vi.fn(), runtime: vi.fn(), projects: vi.fn(), applyPlan: vi.fn() }));
vi.mock('@/lib/product-analytics/product-analytics', () => ({ captureProductEvent: mocks.capture }));
vi.mock('@/lib/db', () => ({ db: () => Object.assign(mocks.sql, { json: (value: unknown) => value, begin: (run: (sql: unknown) => Promise<unknown>) => run(mocks.sql) }) }));
vi.mock('@/lib/auth/principal', async original => ({ ...await original<typeof import('@/lib/auth/principal')>(), apiPrincipal: mocks.principal }));
vi.mock('@/lib/runtime/runtime', () => ({ createTenantRuntime: mocks.runtime }));
vi.mock('@/lib/billing/plans', async original => ({ ...await original<typeof import('@/lib/billing/plans')>(), applyPlanToPrincipal: mocks.applyPlan }));
vi.mock('@/lib/mcp/oauth-repository', () => ({ listMcpProjects: mocks.projects }));
vi.mock('@/lib/assistants/tool-catalog', () => ({ principalToolSelection: async () => ({ profile: 'full', providers: null }) }));

import { setOrganizationAdAccountEnabled } from '@/lib/repository';
import { requireEditingSeat } from '@/lib/organizations/member-capacity';
import { changeOrganizationMemberRole } from '@/lib/organizations/tenant-admin';
import { routeMcpProjects } from '@/lib/mcp/projects';
import { POST as callRestTool } from '@/app/api/v1/tools/[tool]/route';

const actor = { userId: 'actor', organizationId: '11111111-1111-4111-8111-111111111111' };
const paidProjectId = '22222222-2222-4222-8222-222222222222';
const free: TenantPrincipal = { ...actor, role: 'owner', scopes: ['tools:read'], grantedScopes: ['tools:read', 'tools:write'], entitlement: { planId: 'free', planName: 'Free', writeAccess: true } };
const account = { principal: free, provider: 'google' as const, accountId: 'private-account-id', enabled: true, maxActiveAccounts: 2, currentPlan: 'Free', recommendedPlan: 'pro' as const };
const handler = vi.fn(async () => ({ ok: true }));
const registry = new ToolRegistry();
registry.register(defineTool({ name: 'write_test', namespace: 'core', description: 'Fixture', input: z.object({}), annotations: { readOnly: false }, handler }));
registry.register(defineTool({ name: 'read_test', namespace: 'core', description: 'Fixture', input: z.object({}), annotations: { readOnly: true }, handler }));
const runtime = { registry, ctx: {} } as AdportRuntime;
let capacity: number;

beforeEach(() => {
  vi.clearAllMocks(); capacity = 2;
  mocks.sql.mockImplementation(async (parts: TemplateStringsArray) => {
    const query = parts.join(' ');
    if (query.includes('for update of company')) return [{ id: 'company' }];
    if (query.includes('select count(*)::int as count')) return [{ count: capacity }];
    if (query.includes('select organization_group_id')) return [{ organizationGroupId: 'company' }];
    if (query.includes('from private.project_memberships')) return [{ organizationId: actor.organizationId, role: 'owner' }];
    if (query.includes('select account_selection_id, status')) return [{ status: 'connected' }];
    if (query.includes('select enabled, name')) return [{ enabled: false, name: 'Private ad account' }];
    if (query.includes('organization_editing_member_count')) return [{ count: 1, existing: false }];
    if (query.includes('select subscription.plan')) return [{ plan: 'free', status: 'active' }];
    if (query.includes('select member.role')) return [{ role: 'owner' }];
    return [];
  });
  mocks.runtime.mockResolvedValue(runtime);
  mocks.principal.mockResolvedValue(free);
  mocks.projects.mockResolvedValue([{ id: paidProjectId, name: 'Paid', providers: [] }, { id: actor.organizationId, name: 'Free', providers: [] }]);
  mocks.applyPlan.mockImplementation(async principal => ({ ...free, ...principal, scopes: ['tools:read'], role: 'owner', entitlement: free.entitlement }));
});

describe('server-originated paywall events', () => {
  it('tracks only a blocked account activation, never account identity or a successful activation', async () => {
    await expect(setOrganizationAdAccountEnabled(account)).rejects.toMatchObject({ code: 'PLAN_LIMIT' });
    expect(mocks.capture).toHaveBeenCalledExactlyOnceWith(actor, { event: 'plan_limit_reached', limit_kind: 'active_accounts', recommended_plan: 'pro', surface: 'dashboard' });
    expect(JSON.stringify(mocks.capture.mock.calls)).not.toContain(account.accountId);
    capacity = 1;
    await setOrganizationAdAccountEnabled(account);
    expect(mocks.capture).toHaveBeenCalledTimes(1);
  });

  it('attributes editing-seat rejections to the requesting actor, not the invited member', async () => {
    await expect(requireEditingSeat(mocks.sql as never, actor.organizationId, 'member', 'recipient', actor.userId)).rejects.toMatchObject({ code: 'PLAN_LIMIT' });
    expect(mocks.capture).toHaveBeenCalledExactlyOnceWith(actor, { event: 'plan_limit_reached', limit_kind: 'members', recommended_plan: 'pro', surface: 'dashboard' });
    await requireEditingSeat(mocks.sql as never, actor.organizationId, 'viewer', 'recipient', actor.userId);
    expect(mocks.capture).toHaveBeenCalledTimes(1);
  });

  it('offers an upgrade when a viewer is promoted without a free seat', async () => {
    const answer = mocks.sql.getMockImplementation()!;
    mocks.sql.mockImplementation(async (parts: TemplateStringsArray) => parts.join(' ').includes('select role from public.organization_memberships') ? [{ role: 'viewer' }] : answer(parts));
    const updates = () => mocks.sql.mock.calls.filter(([parts]) => parts.join(' ').includes('update public.organization_memberships'));
    await expect(changeOrganizationMemberRole(free, 'viewer', 'member')).rejects.toMatchObject({ code: 'PLAN_LIMIT', details: { kind: 'members', recommendedPlan: 'pro' } });
    expect(updates()).toHaveLength(0);
    expect(mocks.capture).toHaveBeenCalledExactlyOnceWith(actor, { event: 'plan_limit_reached', limit_kind: 'members', recommended_plan: 'pro', surface: 'dashboard' });
    await changeOrganizationMemberRole(free, 'viewer', 'viewer');
    expect(updates()).toHaveLength(1);
  });

  it('keeps REST write rejections without executing the tool or treating permission failures as paywalls', async () => {
    const request = () => new Request('https://app.adport.test/api/v1/tools/write_test', { method: 'POST', body: '{}' });
    const params = { params: Promise.resolve({ tool: 'write_test' }) };
    const response = await callRestTool(request(), params);
    expect(response.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
    mocks.principal.mockResolvedValue({ ...free, grantedScopes: ['tools:read'] });
    expect((await callRestTool(request(), params)).status).toBe(403);
    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it('respects the selected project’s permissions without a plan upsell', async () => {
    const scoped = routeMcpProjects(runtime, { ...free, organizationId: paidProjectId });
    await expect(scoped.registry.call('write_test', { project_id: actor.organizationId }, scoped.ctx)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    expect(handler).not.toHaveBeenCalled();
    await expect(scoped.registry.call('write_test', { project_id: '99999999-9999-4999-8999-999999999999' }, scoped.ctx)).rejects.toBeInstanceOf(AdportError);
    expect(mocks.capture).not.toHaveBeenCalled();
  });
});
