import 'server-only';
import { canonicalAccountId, type DatePreset, type DateRange, type ReportRow } from '@adport/core';
import { createTenantRuntime } from './runtime';
import { listConnections } from '../repository';
import { describeProviderError } from '../connections/provider-errors';
import type { TenantPrincipal } from '../types';
import type { DashboardReportSummary } from '@/lib/dashboard/report-summary';

interface ProviderReadWarning { provider: string; message: string }
export type ReadResult<T> =
  | { ok: true; data: T; connected: boolean; warnings: ProviderReadWarning[] }
  | { ok: false; error: string; connected: boolean; warnings: ProviderReadWarning[] };

async function hasConnectedProvider(organizationId: string): Promise<boolean> {
  return (await listConnections(organizationId)).some((connection) => connection.status === 'connected');
}

function message(error: unknown, provider?: string): string {
  return describeProviderError(error, provider);
}

/** `missing` is Adport's own sentence. The rest of a message comes from the platform. */
type ReportError = { provider: string; message: string; missing?: string };
function warnings(errors: ReportError[]): ProviderReadWarning[] {
  return errors.map(({ provider, message: text, missing }) => {
    const reason = text === missing ? undefined : message(new Error(text), provider);
    return { provider, message: [missing, reason].filter(Boolean).join(' ') };
  });
}

/** Server-side campaign report across connected providers, via the shared registry. */
export async function readReport(principal: TenantPrincipal, dateRange: DatePreset | DateRange, scope?: { provider: string; account: string }): Promise<ReadResult<{ rows: ReportRow[]; truncated: boolean; summary?: DashboardReportSummary }>> {
  const connected = await hasConnectedProvider(principal.organizationId);
  if (!connected) return { ok: true, data: { rows: [], truncated: false }, connected, warnings: [] };
  try {
    const runtime = await createTenantRuntime(principal);
    const result = await runtime.registry.call('report', {
      ...(scope ? { provider: scope.provider, account_ids: [scope.account] } : {}),
      level: 'campaign', metrics: ['spend', 'impressions', 'clicks', 'conversions', 'roas'], date_range: dateRange,
      limit: 250, continue_on_error: true,
    }, runtime.ctx) as { rows: ReportRow[]; truncated: boolean; summary: DashboardReportSummary; errors: ReportError[] };
    return { ok: true, data: { rows: scope ? result.rows.filter(row => row.provider === scope.provider && canonicalAccountId(row.provider, row.accountId) === canonicalAccountId(row.provider, scope.account)) : result.rows, truncated: result.truncated, summary: result.summary }, connected, warnings: warnings(result.errors) };
  } catch (error) {
    return { ok: false, error: message(error), connected, warnings: [] };
  }
}
