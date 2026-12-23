import catalog from './plan-catalog.json';
import type { BillingInterval, PlanId } from './plans';

const order: PlanId[] = ['free', 'pro', 'growth', 'business', 'enterprise'];

export function planChangeLabel(current: PlanId, target: PlanId, interval: BillingInterval): string {
  if (current === target) return `Switch to ${interval === 'annual' ? 'yearly' : 'monthly'} billing`;
  return `${order.indexOf(target) > order.indexOf(current) ? 'Upgrade' : 'Downgrade'} to ${catalog[target].name}`;
}
