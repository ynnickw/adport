import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY, type Policy } from '@adport/core';
import { createPolicySettingsDraft, policySettingsInput } from '@/lib/dashboard/policy-settings';

const mocks = vi.hoisted(() => ({ session: vi.fn(), query: vi.fn(), json: vi.fn() }));
vi.mock('@/lib/auth/principal', () => ({ sessionPrincipal: mocks.session }));
vi.mock('@/lib/db', () => ({ db: () => Object.assign(mocks.query, { json: mocks.json, begin: async (run: (sql: unknown) => Promise<void>) => run(mocks.query) }) }));
import { PATCH } from '@/app/api/settings/route';

const organizationId = '11111111-1111-4111-8111-111111111111';
const request = (body: unknown) => new Request('https://app.adport.test/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

let stored: Policy;

beforeEach(() => {
  vi.resetAllMocks();
  stored = DEFAULT_POLICY;
  mocks.session.mockResolvedValue({ organizationId, userId: 'owner', role: 'owner', scopes: [] });
  mocks.query.mockImplementation(async (parts: TemplateStringsArray) => {
    const query = parts.join(' ');
    if (query.includes('for update of company')) return [{ id: organizationId }];
    if (query.includes('select organization_group_id')) return [{ organizationGroupId: organizationId }];
    if (query.includes('select policy from')) return [{ policy: stored }];
    if (query.includes('from private.project_memberships')) return [{ organizationId, role: 'owner' }];
    return [];
  });
  mocks.json.mockImplementation(value => value);
});

describe('policy settings save boundary', () => {
  it('accepts limits turned off by the form and persists null while keeping validation required', async () => {
    const draft = createPolicySettingsDraft(DEFAULT_POLICY, []);
    draft.budgetChangeEnabled = false;
    const input = policySettingsInput(draft);
    const response = await PATCH(request({ organizationId, openedPolicy: DEFAULT_POLICY, ...input }));
    expect(response.status).toBe(200);
    expect(mocks.session).toHaveBeenCalledWith(organizationId);
    expect(mocks.json).toHaveBeenCalledWith(expect.objectContaining({ require_validation: true, max_budget_delta_pct: null, max_daily_budget_micros: null }));
    expect(await response.json()).toMatchObject({ updated: true, policy: input.policy });
  });

  it('ignores a history period sent by an older page, because the plan sets it', async () => {
    const response = await PATCH(request({ organizationId, openedPolicy: DEFAULT_POLICY, policy: DEFAULT_POLICY, dataRetentionDays: 1 }));
    expect(response.status).toBe(200);
    expect(await response.json()).not.toHaveProperty('dataRetentionDays');
    expect(mocks.query.mock.calls.some(([parts]) => parts.join(' ').includes('data_retention_days'))).toBe(false);
  });

  it.each([['an older policy', { openedPolicy: DEFAULT_POLICY }], ['no policy', {}]])('keeps safeguards that were saved after the page was opened with %s', async (_name, opened) => {
    stored = { ...DEFAULT_POLICY, require_dashboard_approval: true, max_daily_budget_micros: 100_000_000 };
    const response = await PATCH(request({ organizationId, ...opened, policy: { ...DEFAULT_POLICY, paused_creation: false } }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'The policy changed after you opened this page. Reload the page, then repeat your change.' });
    expect(mocks.query.mock.calls.some(([parts]) => /update public\.organization_settings|insert into/.test(parts.join(' ')))).toBe(false);
  });

  it('rejects an attempt to turn off the preview gate before saving', async () => {
    expect((await PATCH(request({ organizationId, policy: { ...DEFAULT_POLICY, require_validation: false } }))).status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it.each(['member', 'viewer'])('keeps policy edits restricted for %s', async role => {
    mocks.session.mockResolvedValue({ organizationId, userId: 'user', role, scopes: [] });
    expect((await PATCH(request({ organizationId, policy: DEFAULT_POLICY }))).status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
