import { expect, it } from 'vitest';
import { parsePlanId, storedPlanId } from '@/lib/billing/plan-ids';
import { productEventSchema } from '@/lib/product-analytics/analytics-events';
import catalog from '@/lib/billing/plan-catalog.json';

it.each([
  ['reader', 'free'], ['operator', 'pro'], ['premium', 'growth'], ['agency', 'business'], ['enterprise', 'enterprise'],
] as const)('maps %s to the same entitlement and analytics ID as %s', (old, current) => {
  expect(storedPlanId(old)).toBe(current);
  expect(storedPlanId(current)).toBe(current);
  expect(catalog[current].id).toBe(current);
  expect(productEventSchema.parse({ event: 'checkout_started', target_plan: old, interval: 'annual' }))
    .toMatchObject({ target_plan: current });
});

it('rejects unknown plans rather than silently granting or removing access', () => {
  expect(parsePlanId('constructor')).toBeUndefined();
  expect(parsePlanId(['growth'])).toBeUndefined();
  expect(() => storedPlanId('unknown')).toThrow('Unknown stored subscription plan');
});
