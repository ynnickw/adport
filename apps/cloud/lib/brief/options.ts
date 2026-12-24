import type { BriefBudgetView, BudgetPace, MonthProgress } from '@adport/core';

// Browser-safe rules and labels shared by the dashboard, emails and tool previews.
/** A forecast is never exact, so small differences do not count. */
const OVER = 1.05, UNDER = 0.9;
/** Too few days say little about a slow start. */
const UNDER_FROM_DAY = 7;

export type Pace = Extract<BudgetPace, 'on_track' | 'over_pace' | 'under_pace' | 'exceeded'>;
export interface Reading { spent: number; projected: number }

export function budgetPace(amount: number, { spent, projected }: Reading, day: number): Pace {
  if (spent > amount + 0.005) return 'exceeded';
  if (projected > amount * OVER) return 'over_pace';
  return day >= UNDER_FROM_DAY && projected < amount * UNDER ? 'under_pace' : 'on_track';
}

/** Spend per day from now on that lands on the budget. */
export const dailyTarget = (amount: number, spent: number, progress: Pick<MonthProgress, 'remainingDays'>) =>
  progress.remainingDays > 0 ? Math.max(0, amount - spent) / progress.remainingDays : 0;

export const PACE_STATUS: Record<BudgetPace, [label: string, tone: string]> = {
  pending: ['Checking', 'neutral'], on_track: ['On track', ''], over_pace: ['Heading over', 'warn'], under_pace: ['Behind', 'warn'],
  exceeded: ['Over budget', 'critical'], error: ['Check failed', 'warn'], no_accounts: ['No account', 'warn'], not_visible: ['Limited access', 'neutral'],
};

export const money = (value: number, currency: string) => {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).format(value); } catch { return `${value.toFixed(2)} ${currency}`; }
};
export const longDate = (value: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
export const monthName = (month: string) => new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
export const sameScope = (a: Pick<BriefBudgetView, 'provider' | 'ad_account_id' | 'currency'>, b: Pick<BriefBudgetView, 'provider' | 'ad_account_id' | 'currency'>) =>
  a.provider === b.provider && a.ad_account_id === b.ad_account_id && a.currency === b.currency;
