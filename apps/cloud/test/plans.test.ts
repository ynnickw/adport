import { describe, expect, it, vi } from 'vitest';
import { applyPlanToPrincipal, PLANS } from '@/lib/billing/plans';

vi.mock('@/lib/db', () => ({
  db: () => {
    const query = () => Promise.resolve([{
      plan: 'free', status: 'active', providerCustomerId: null, providerSubscriptionId: null,
      currentPeriodEnd: null, cancelAtPeriodEnd: false,
    }]);
    return query;
  },
}));

describe('Cloud plans', () => {
  it('includes guarded changes on every plan and leaves Enterprise accounts unlimited', () => {
    expect(Object.values(PLANS).every(plan => plan.writeAccess)).toBe(true);
    expect(PLANS.enterprise.maxActiveAccounts).toBeNull();
  });

  it('keeps credential grants while applying the current plan to effective scopes', async () => {
    const principal = await applyPlanToPrincipal({
      organizationId: 'org-free',
      role: 'owner',
      scopes: ['tools:read', 'tools:write'],
    });

    expect(principal.scopes).toEqual(['tools:read', 'tools:write']);
    expect(principal.grantedScopes).toEqual(['tools:read', 'tools:write']);
  });
});
