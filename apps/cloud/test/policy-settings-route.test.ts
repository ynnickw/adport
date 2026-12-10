import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '@adport/core';
import { createPolicySettingsDraft, policySettingsInput } from '@/lib/dashboard/policy-settings';

const mocks = vi.hoisted(() => ({ session: vi.fn(), query: vi.fn(), json: vi.fn(), capture: vi.fn() }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/billing/plans', () => ({ getOrganizationEntitlement: async () => ({ plan: { name: 'Growth', maxRetentionDays: 90 } }), recommendedUpgradePlan: () => 'premium' }));
vi.mock('@/lib/product-analytics/product-analytics', () => ({ captureProductEvent: mocks.capture }));
vi.mock('@/lib/db', () => ({ db: () => Object.assign(mocks.query, { json: mocks.json, begin: async (run: (sql: unknown) => Promise<void>) => run(mocks.query) }) }));
import { PATCH } from '@/app/api/settings/route';

const organizationId = '11111111-1111-4111-8111-111111111111';
const request = (body: unknown) => new Request('https://app.adport.test/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ organizationId, userId: 'owner', role: 'owner', scopes: [] });
  mocks.query.mockImplementation(async (parts: TemplateStringsArray) => {
    const query = parts.join(' ');
    if (query.includes('for update of company')) return [{ id: organizationId }];
    if (query.includes('select organization_group_id')) return [{ organizationGroupId: organizationId }];
    if (query.includes('from private.project_memberships')) return [{ organizationId, role: 'owner' }];
    return [];
  });
  mocks.json.mockImplementation(value => value);
});

describe('policy settings save boundary', () => {
  it('accepts limits turned off by the form and persists null while keeping validation required', async () => {
    const draft = createPolicySettingsDraft(DEFAULT_POLICY, 30, []);
    draft.budgetChangeEnabled = false;
    const input = policySettingsInput(draft);
    const response = await PATCH(request({ organizationId, ...input }));
    expect(response.status).toBe(200);
    expect(mocks.session).toHaveBeenCalledWith(organizationId);
    expect(mocks.json).toHaveBeenCalledWith(expect.objectContaining({ require_validation: true, max_budget_delta_pct: null, max_daily_budget_micros: null }));
    expect(await response.json()).toMatchObject({ updated: true, policy: input.policy });
    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it('reports a retention entitlement rejection without applying settings', async () => {
    const response = await PATCH(request({ organizationId, policy: DEFAULT_POLICY, dataRetentionDays: 180 }));
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ code: 'PLAN_LIMIT', planLimit: { kind: 'retention' } });
    expect(mocks.capture).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ organizationId, userId: 'owner' }), { event: 'plan_limit_reached', limit_kind: 'retention', recommended_plan: 'premium', surface: 'dashboard' });
    expect(mocks.json).not.toHaveBeenCalled();
  });

  it('rejects an attempt to turn off the preview gate before saving', async () => {
    expect((await PATCH(request({ organizationId, policy: { ...DEFAULT_POLICY, require_validation: false }, dataRetentionDays: 30 }))).status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it.each(['member', 'viewer'])('keeps policy edits restricted for %s', async role => {
    mocks.session.mockResolvedValue({ organizationId, userId: 'user', role, scopes: [] });
    expect((await PATCH(request({ organizationId, policy: DEFAULT_POLICY, dataRetentionDays: 30 }))).status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
