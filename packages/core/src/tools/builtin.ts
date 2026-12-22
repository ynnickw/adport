import { z } from 'zod';
import { DATE_PRESETS, ENTITY_LEVELS, METRICS, type NormalizedQuery, type ReportRow } from '../model.js';
import { selectConnectedProviders, type Account } from '../provider.js';
import { AdportError } from '../errors.js';
import { defineTool, type AnyToolDefinition } from './registry.js';
import { summarizeReport } from '../report-summary.js';
import { accountsOutput, reportOutput } from './outputs.js';
import { canonicalAccountId } from '../account-id.js';
import { reportPeriods } from '../report-dates.js';

const dateRangeSchema = z.union([
  z.enum(DATE_PRESETS),
  z.object({
    start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD'),
    end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD'),
  }),
]);

export function builtinTools(): AnyToolDefinition[] {
  return [
    defineTool({
      name: 'accounts_list',
      output: accountsOutput,
      namespace: 'core',
      description: 'List connected ad accounts across all providers (or one provider).',
      input: z.object({
        provider: z.string().optional().describe('Limit to one provider id, e.g. "google".'),
        continue_on_error: z.boolean().default(false).describe('Return successful providers plus per-provider errors instead of failing the whole read.'),
      }),
      annotations: { readOnly: true, openWorld: false },
      async handler(input, ctx) {
        const providers = selectConnectedProviders(ctx.providers, input.provider);
        const accounts: Account[] = [];
        const errors: Array<{ provider: string; message: string }> = [];
        for (const provider of providers) {
          try {
            accounts.push(...(await provider.listAccounts()));
          } catch (error) {
            if (!input.continue_on_error) throw error;
            errors.push({ provider: provider.id, message: error instanceof Error ? error.message : String(error) });
          }
        }
        return { accounts, errors };
      },
    }),
    defineTool({
      name: 'report',
      output: reportOutput,
      namespace: 'core',
      description:
        'Cross-platform performance report with normalized metrics (spend, clicks, conversions, ROAS, ...). ' +
        'Rows are capped by `limit`; the response says when it truncated. ' +
        'Use summary.groups for currency-separated totals and spend-weighted ROAS; never average row ratios or combine currencies. Null metrics are unavailable. ' +
        'Use granularity=day for real daily observations, up to 31 days; this makes one report read per provider per day.',
      input: z.object({
        provider: z.string().optional().describe('Limit to one provider id.'),
        account_ids: z.array(z.string()).optional().describe('Filter to available accounts. Cross-provider requests route each ID only to its matching provider; set provider to disambiguate shared IDs.'),
        level: z.enum(ENTITY_LEVELS).default('campaign'),
        metrics: z.array(z.enum(METRICS)).min(1).default(['spend', 'impressions', 'clicks', 'conversions']),
        date_range: dateRangeSchema.default('last_7_days'),
        granularity: z.enum(['total', 'day']).default('total').describe('Daily observations use exact-date provider reads; missing days are not invented as zero.'),
        limit: z.number().int().positive().max(1000).default(100),
        continue_on_error: z.boolean().default(false).describe('Return successful providers plus per-provider errors instead of failing the whole read.'),
      }),
      annotations: { readOnly: true, openWorld: false },
      async handler(input, ctx) {
        const periods = reportPeriods(input.date_range, input.granularity);
        const providers = selectConnectedProviders(ctx.providers, input.provider)
          .filter(provider => provider.capabilities().reporting !== false);
        if (input.provider && !providers.length) throw new AdportError('INVALID_INPUT', 'This integration exposes configuration; use its native read tools.');
        const query: NormalizedQuery = {
          accountIds: input.account_ids,
          level: input.level,
          metrics: input.metrics,
          dateRange: input.date_range,
          limit: input.limit,
        };
        const rows: ReportRow[] = [];
        const errors: Array<{ provider: string; message: string; date?: string }> = [];
        const warnings: Array<{ provider: string; message: string }> = [];
        const accountMetadata = new Map<string, Account[]>();
        const routedIds = new Map<string, string[]>();
        const failedDiscovery = new Set<string>();
        if (input.account_ids && !input.provider) {
          // Never fan out one provider's IDs to another provider. Resolve first,
          // then retain the provider's own account-scope authorization on reads.
          const matched = new Set<string>();
          for (const provider of providers) {
            try {
              const accounts = (await provider.listAccounts()).filter((a) => a.provider === provider.id);
              accountMetadata.set(provider.id, accounts);
              const ids: string[] = [];
              for (const requested of input.account_ids) {
                const account = accounts.find((a) => canonicalAccountId(provider.id, requested) === canonicalAccountId(provider.id, a.id));
                if (account) { matched.add(requested); ids.push(account.id); }
              }
              routedIds.set(provider.id, [...new Set(ids)]);
            } catch (error) {
              if (!input.continue_on_error) throw error;
              failedDiscovery.add(provider.id);
              errors.push({ provider: provider.id, message: error instanceof Error ? error.message : String(error) });
            }
          }
          if (input.account_ids.some((id) => !matched.has(id))) {
            const error = new AdportError('INVALID_INPUT', 'Some requested accounts could not be resolved in the connected providers. Use accounts_list and select available account IDs.');
            if (!input.continue_on_error) throw error;
            errors.push({ provider: 'core', message: error.message });
          }
        }
        let providerTruncated = false;
        // Overlap independent platforms only when partial results are allowed.
        // Keep daily requests sequential and merge in discovery order so a slow
        // provider does not lose its place when the row limit is applied.
        const width = input.continue_on_error && input.granularity === 'total' ? 3 : 1;
        const readProvider = async (provider: typeof providers[number]) => {
          const result = { rows: [] as ReportRow[], errors: [] as typeof errors, warnings: [] as typeof warnings };
          if (failedDiscovery.has(provider.id)) return result;
          const accountIds = routedIds.get(provider.id) ?? query.accountIds;
          if (accountIds?.length === 0) return result;
          try {
            const providerRows: ReportRow[] = [];
            for (const period of periods) {
              try {
                const report = await provider.report({ ...query, accountIds, dateRange: input.granularity === 'day' ? period : query.dateRange });
                providerTruncated ||= report.truncated === true;
                providerRows.push(...report.rows.map(row => input.granularity === 'day' ? { ...row, date: period.start } : row));
              } catch (error) {
                if (!input.continue_on_error) throw error;
                result.errors.push({ provider: provider.id, message: error instanceof Error ? error.message : String(error), ...(input.granularity === 'day' ? { date: period.start } : {}) });
              }
            }
            let accounts: Account[] = accountMetadata.get(provider.id) ?? [];
            if (!accountMetadata.has(provider.id) && providerRows.some((row) => !row.currency)) {
              try {
                accounts = await provider.listAccounts();
              } catch {
                // Reporting can succeed even if account metadata is unavailable.
                result.warnings.push({ provider: provider.id, message: 'Account currency lookup failed; unlabelled monetary values must remain separated by account.' });
              }
            }
            const currencies = new Map(accounts.filter((a) => a.provider === provider.id).map((a) => [a.id, a.currency]));
            result.rows.push(...providerRows.map((row) => {
              const currency = row.currency || currencies.get(row.accountId);
              return currency ? { ...row, currency } : row;
            }));
          } catch (error) {
            if (!input.continue_on_error) throw error;
            result.errors.push({ provider: provider.id, message: error instanceof Error ? error.message : String(error) });
          }
          return result;
        };
        for (let index = 0; index < providers.length; index += width) {
          const batch = await Promise.all(providers.slice(index, index + width).map(readProvider));
          for (const result of batch) {
            rows.push(...result.rows);
            errors.push(...result.errors);
            warnings.push(...result.warnings);
          }
        }
        const truncated = providerTruncated || rows.length > input.limit;
        const returnedRows = rows.slice(0, input.limit);
        return { rows: returnedRows, summary: summarizeReport(returnedRows, !truncated && errors.length === 0), truncated, errors, warnings, date_range: input.date_range, granularity: input.granularity, resolved_date_range: { start: periods[0]!.start, end: periods.at(-1)!.end } };
      },
    }),
  ];
}
