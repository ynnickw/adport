import catalog from './plan-catalog.json';
import { PLAN_IDS, type PlanId } from './plan-ids';
import type { BillingInterval } from './plans';

export function planChangeLabel(current: PlanId, target: PlanId, interval: BillingInterval): string {
  if (current === target) return `Switch to ${interval === 'annual' ? 'yearly' : 'monthly'} billing`;
  return `${PLAN_IDS.indexOf(target) > PLAN_IDS.indexOf(current) ? 'Upgrade' : 'Downgrade'} to ${catalog[target].name}`;
}
