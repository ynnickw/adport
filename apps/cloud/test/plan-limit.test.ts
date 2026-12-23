import { describe, expect, it } from 'vitest';
import { PlanLimitError, planLimitFromResponse, recommendUpgradePlan, billingUpgradePath } from '../lib/billing/plan-limit';
import { apiError } from '../lib/http';

describe('plan limit responses', () => {
  it('returns a structured payment-required response for the upgrade modal', async () => {
    const response = apiError(new PlanLimitError({
      kind: 'active_accounts',
      currentPlan: 'Free',
      recommendedPlan: 'pro',
      message: 'This plan supports 2 active ad accounts. Disable another account first.',
    }), 403);

    expect(response.status).toBe(402);
    const body = await response.json();
    expect(body).toMatchObject({
      code: 'PLAN_LIMIT',
      planLimit: {
        kind: 'active_accounts',
        currentPlan: 'Free',
        recommendedPlan: 'pro',
      },
    });
    expect(planLimitFromResponse(body)?.message).toMatch(/2 active ad accounts/);
  });

  it('does not treat ordinary API failures as plan limits', () => {
    expect(planLimitFromResponse({ error: 'Forbidden' })).toBeUndefined();
  });
});

describe('upgrade recommendations', () => {
  it('fits the whole requested account batch instead of recommending an insufficient next tier', () => {
    expect(recommendUpgradePlan('free', { activeAccounts: 3 })).toBe('pro');
    expect(recommendUpgradePlan('free', { activeAccounts: 12 })).toBe('growth');
    expect(recommendUpgradePlan('pro', { activeAccounts: 35 })).toBe('business');
    expect(recommendUpgradePlan('growth', { activeAccounts: 65 })).toBe('enterprise');
  });
  it('fits seats and retention while keeping the current tier as a floor', () => {
    expect(recommendUpgradePlan('free', { members: 7 })).toBe('business');
    expect(recommendUpgradePlan('pro', { retentionDays: 730 })).toBe('business');
    expect(recommendUpgradePlan('growth', { members: 2 })).toBe('business');
  });
  it('keeps organization context in shareable upgrade links', () => {
    expect(billingUpgradePath({ kind: 'members', recommendedPlan: 'growth', projectId: 'project-id' }))
      .toBe('/dashboard/billing?intent=members&plan=growth&projectId=project-id');
  });
  it('rejects malformed plan-limit payloads', () => {
    expect(planLimitFromResponse({ code: 'PLAN_LIMIT', planLimit: { kind: 'other', recommendedPlan: 'pro', message: 'Limit' } })).toBeUndefined();
    expect(planLimitFromResponse({ code: 'PLAN_LIMIT', planLimit: { kind: 'members', recommendedPlan: 'external', message: 'Limit' } })).toBeUndefined();
  });
});
