export const PLAN_IDS = ['free', 'pro', 'growth', 'business', 'enterprise'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const legacyIds = {
  free: 'reader', pro: 'operator', growth: 'premium', business: 'agency', enterprise: 'enterprise',
} as const satisfies Record<PlanId, string>;

export function parsePlanId(value: unknown): PlanId | undefined {
  return PLAN_IDS.find(id => value === id || value === legacyIds[id]);
}

export function storedPlanId(value: unknown): PlanId {
  const id = parsePlanId(value);
  if (!id) throw new Error('Unknown stored subscription plan.');
  return id;
}
