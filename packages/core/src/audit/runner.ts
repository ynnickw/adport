import { uniqueAccountIds } from '../account-id.js';
import { resolveDateRange, type DatePreset, type DateRange, type Report, type ReportRow } from '../model.js';
import { selectReportingProviders, type Account, type AdProvider, type ProviderRegistry } from '../provider.js';
import { AdportError } from '../errors.js';
import { reportErrors, routeAccounts, UNMATCHED_ACCOUNTS, withCurrency } from '../report-accounts.js';
import { corePerformancePack } from './packs/core-performance.js';
import { FindingsStore, type FindingsRepository } from './store.js';
import type { AuditFinding, RulePack } from './types.js';

export interface AuditRunOptions {
  provider?: string;
  accountIds?: string[];
  dateRange?: DateRange | DatePreset;
  packs?: RulePack[];
  configOverrides?: Record<string, number>;
  /** Set false for a read-only preview that evaluates rules without saving findings. */
  persist?: boolean;
}

export interface AuditRunResult {
  findings: AuditFinding[];
  counts: { critical: number; warn: number; info: number };
  evaluatedAccounts: number;
  range: DateRange;
  /** Platforms, or parts of them, that could not be checked. */
  errors: Array<{ provider: string; message: string; missing?: string }>;
}

/**
 * The audit engine (OPA pattern): providers supply normalized state as input,
 * rule packs supply the checks, the runner evaluates and returns structured
 * findings. Rules never call provider APIs directly.
 */
export class AuditRunner {
  constructor(
    private readonly providers: ProviderRegistry,
    private readonly store: FindingsRepository = new FindingsStore(),
  ) {}

  async run(options: AuditRunOptions = {}): Promise<AuditRunResult> {
    const range = resolveDateRange(options.dateRange ?? 'last_30_days');
    const packs = options.packs ?? [corePerformancePack];
    const providers = selectReportingProviders(this.providers, options.provider);
    const routed = options.accountIds && !options.provider ? await routeAccounts(providers, options.accountIds) : undefined;
    if (routed?.unmatched && !routed.failures.size) throw new AdportError('INVALID_INPUT', UNMATCHED_ACCOUNTS);
    const selected = providers.filter((provider) => routed?.ids.get(provider.id)?.length !== 0);

    const findings: AuditFinding[] = [];
    const errors: AuditRunResult['errors'] = [];
    const failures: unknown[] = [];
    let evaluatedAccounts = 0;

    for (const provider of selected) {
      let report: Report;
      try {
        if (routed?.failures.has(provider.id)) throw routed.failures.get(provider.id);
        report = await provider.report({
          accountIds: routed?.ids.get(provider.id) ?? (options.accountIds && uniqueAccountIds(provider.id, options.accountIds)),
          level: 'campaign',
          metrics: ['spend', 'impressions', 'clicks', 'conversions', 'conversion_value', 'ctr', 'cpc', 'cpa', 'roas'],
          dateRange: options.dateRange ?? 'last_30_days',
          limit: 1000,
        });
      } catch (error) {
        failures.push(error);
        errors.push({ provider: provider.id, message: error instanceof Error ? error.message : String(error) });
        continue;
      }
      errors.push(...reportErrors(provider.id, report));
      if (report.truncated) errors.push({ provider: provider.id, message: 'There are too many campaigns for one audit, so some were not checked. Audit fewer accounts at a time.' });
      report.rows = await labelCurrencies(provider, report.rows, routed?.accounts.get(provider.id));
      const byAccount = new Map<string, ReportRow[]>();
      for (const row of report.rows) {
        const rows = byAccount.get(row.accountId) ?? [];
        rows.push(row);
        byAccount.set(row.accountId, rows);
      }
      const actions = provider.standardActions?.() ?? {};

      for (const [accountId, rows] of byAccount) {
        evaluatedAccounts += 1;
        for (const pack of packs) {
          const config = { ...pack.defaults, ...options.configOverrides };
          for (const rule of pack.rules) {
            for (const ruleFinding of rule.evaluate({ provider: provider.id, accountId, currency: rows[0]?.currency, rows, range, actions, config })) {
              const id = `${rule.id}:${provider.id}:${accountId}:${ruleFinding.entity.id}`;
              const existing = await this.store.get(id);
              // Respect earlier human decisions: don't reopen dismissed/applied findings.
              if (existing && existing.status !== 'open') continue;
              const now = new Date().toISOString();
              const finding: AuditFinding = {
                id,
                ruleId: rule.id,
                severity: ruleFinding.severity,
                provider: provider.id,
                accountId,
                entity: ruleFinding.entity,
                title: ruleFinding.title,
                detail: ruleFinding.detail,
                recommendation: ruleFinding.recommendation,
                proposedAction: ruleFinding.proposedAction,
                metrics: ruleFinding.metrics,
                dateRange: range,
                status: 'open',
                createdAt: existing?.createdAt ?? now,
                updatedAt: now,
              };
              if (options.persist !== false) await this.store.save(finding);
              findings.push(finding);
            }
          }
        }
      }
    }
    if (failures.length && failures.length === selected.length) throw failures[0];

    return {
      findings,
      counts: {
        critical: findings.filter((f) => f.severity === 'critical').length,
        warn: findings.filter((f) => f.severity === 'warn').length,
        info: findings.filter((f) => f.severity === 'info').length,
      },
      evaluatedAccounts,
      range,
      errors,
    };
  }
}

/** Without a currency the amounts are still right, so a failed lookup does not stop the audit. */
async function labelCurrencies(provider: AdProvider, rows: ReportRow[], accounts?: Account[]): Promise<ReportRow[]> {
  if (rows.every((row) => row.currency)) return rows;
  return withCurrency(rows, accounts ?? await provider.listAccounts().catch(() => []));
}
