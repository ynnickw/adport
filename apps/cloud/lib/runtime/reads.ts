import 'server-only';
import { canonicalAccountId } from '../connections/account-scope';
import type { Account, ReportRow, DatePreset, DateRange } from '@adport/core';
import { createTenantRuntime } from './runtime';
import { listConnections } from '../repository';
import { describeProviderError } from '../connections/provider-errors';
import type { TenantPrincipal } from '../types';
import type { DashboardReportSummary } from '@/lib/dashboard/report-summary';

export interface ProviderReadWarning { provider: string; message: string }
export type ReadResult<T> =
  | { ok: true; data: T; connected: boolean; warnings: ProviderReadWarning[] }
  | { ok: false; error: string; connected: boolean; warnings: ProviderReadWarning[] };

async function hasConnectedProvider(organizationId: string): Promise<boolean> {
  return (await listConnections(organizationId)).some((connection) => connection.status === 'connected');
}

function message(error: unknown, provider?: string): string {
  const raw = error instanceof Error ? error.message : String(error);
  console.error('Provider read failed', {
    provider: provider ?? 'unknown',
    code: error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined,
    message: raw.replace(/(bearer|token|secret|authorization)[=: ]+[^\s,;]+/gi, '$1=<redacted>').slice(0, 500),
  });
  return describeProviderError(error, provider);
}

function warnings(errors: Array<{ provider: string; message: string }>): ProviderReadWarning[] {
  return errors.map((error) => ({ provider: error.provider, message: describeProviderError(new Error(error.message), error.provider) }));
}

/** Server-side account inventory across connected providers, via the shared registry. */
export async function readAccounts(principal: TenantPrincipal): Promise<ReadResult<Account[]>> {
  const connected = await hasConnectedProvider(principal.organizationId);
  if (!connected) return { ok: true, data: [], connected, warnings: [] };
  try {
    const runtime = await createTenantRuntime(principal);
    const result = await runtime.registry.call('accounts_list', { continue_on_error: true }, runtime.ctx) as {
      accounts: Account[]; errors: Array<{ provider: string; message: string }>;
    };
    result.errors.forEach((error) => message(new Error(error.message), error.provider));
    return { ok: true, data: result.accounts, connected, warnings: warnings(result.errors) };
  } catch (error) {
    return { ok: false, error: message(error), connected, warnings: [] };
  }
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
    }, runtime.ctx) as { rows: ReportRow[]; truncated: boolean; summary: DashboardReportSummary; errors: Array<{ provider: string; message: string }> };
    result.errors.forEach((error) => message(new Error(error.message), error.provider));
    return { ok: true, data: { rows: scope ? result.rows.filter(row => row.provider === scope.provider && canonicalAccountId(row.provider, row.accountId) === canonicalAccountId(row.provider, scope.account)) : result.rows, truncated: result.truncated, summary: result.summary }, connected, warnings: warnings(result.errors) };
  } catch (error) {
    return { ok: false, error: message(error), connected, warnings: [] };
  }
}
