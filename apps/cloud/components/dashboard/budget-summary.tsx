import type { BriefBudgetView } from '@adport/core';
import { money, monthName, PACE_STATUS } from '@/lib/brief/options';
import { DashboardLink } from './dashboard-navigation';

export function BudgetSummary({ budgets }: { budgets: BriefBudgetView[] }) {
  if (!budgets.length) return null;
  return <DashboardLink className="area-budget" href="/dashboard/brief#budgets">
    {budgets.map(budget => <div key={budget.currency}>
      <div>{monthName(budget.month)} <span>{PACE_STATUS[budget.status][0]}</span></div>
      <strong>{money(budget.spent!, budget.currency)}</strong> of {money(budget.amount, budget.currency)}
      <div className="area-budget-bar" aria-hidden="true">
        <div style={{ width: Math.min(100, 100 * budget.spent! / budget.amount) + '%' }} />
        <i style={{ left: budget.month_elapsed_pct + '%' }} />
      </div>
      {budget.projected !== null && <>Forecast {money(budget.projected, budget.currency)}</>}
    </div>)}
  </DashboardLink>;
}
