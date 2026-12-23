import type postgres from 'postgres';
import { legacyIds, type PlanId } from './plan-ids';

// Resolve the label inside the write statement so either schema works during rollout and rollback.
export function databasePlan(sql: postgres.Sql | postgres.TransactionSql, id: PlanId) {
  return sql`(case when ${id}::text = any(enum_range(null::public.cloud_plan)::text[])
    then ${id}::text else ${legacyIds[id]}::text end)::public.cloud_plan`;
}
