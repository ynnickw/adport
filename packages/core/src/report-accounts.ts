import { canonicalAccountId } from './account-id.js';
import { providerFailure } from './errors.js';
import { limitRows, type Report, type ReportGap, type ReportRow } from './model.js';
import type { Account, AdProvider } from './provider.js';

/** Platforms also list items that were deleted before the period. They only stay when they still have results. */
const isLeftover = ({ entity, metrics }: ReportRow) => entity.level !== 'account' && /^(DELETED|REMOVED)$/i.test(entity.status ?? '') && Object.values(metrics).every((value) => !value);

/**
 * Reads one account after the other until the limit is reached. `read` gets the number of rows that still fit and may return more.
 * When the platform refuses one of several accounts, the report keeps the others and names the refused one.
 */
export async function reportAccounts(accountIds: string[], limit: number, read: (accountId: string, room: number) => Promise<Report>): Promise<Report> {
  const accounts = [...new Set(accountIds)], rows: ReportRow[] = [], errors: ReportGap[] = [], refusals: unknown[] = [];
  let truncated = false;
  for (const accountId of accounts) {
    if (rows.length >= limit) { truncated = true; break; }
    try {
      const room = limit - rows.length, report = await read(accountId, room);
      rows.push(...report.rows.filter((row) => !isLeftover(row)));
      errors.push(...report.errors ?? []);
      truncated ||= report.truncated === true || report.rows.length > room;
    } catch (error) {
      if (providerFailure(error) !== 'permission') throw error;
      refusals.push(error);
      errors.push({ missing: `Account ${accountId} could not be read.`, reason: (error as Error).message });
    }
  }
  // Nothing could be read, so the refusal is the answer.
  if (refusals.length && refusals.length === accounts.length) throw refusals[0];
  return { ...limitRows(rows, limit), ...(truncated ? { truncated } : {}), ...(errors.length ? { errors } : {}) };
}

/** What a report could not read, as errors of a tool result. */
export const reportErrors = (provider: string, { errors = [] }: Report): Array<{ provider: string; message: string; missing: string }> =>
  errors.map(({ missing, reason }) => ({ provider, message: reason ? `${missing} ${reason}` : missing, missing }));

/**
 * Never fan out one provider's IDs to another provider. Each requested ID goes to the provider that lists it.
 * The provider still checks its own account scope when it reads.
 */
export async function routeAccounts(providers: AdProvider[], requested: string[]) {
  const accounts = new Map<string, Account[]>(), ids = new Map<string, string[]>(), failures = new Map<string, unknown>(), matched = new Set<string>();
  for (const provider of providers) {
    try {
      const own = (await provider.listAccounts()).filter((account) => account.provider === provider.id);
      const found = requested.flatMap((id) => {
        const account = own.find((entry) => canonicalAccountId(provider.id, id) === canonicalAccountId(provider.id, entry.id));
        if (account) matched.add(id);
        return account ? [account.id] : [];
      });
      accounts.set(provider.id, own);
      ids.set(provider.id, [...new Set(found)]);
    } catch (error) {
      failures.set(provider.id, error);
    }
  }
  return { accounts, ids, failures, unmatched: requested.some((id) => !matched.has(id)) };
}

export const UNMATCHED_ACCOUNTS = 'Some requested accounts could not be resolved in the connected providers. Use accounts_list and select available account IDs.';

/** Adds the account currency to rows that came without one. */
export function withCurrency(rows: ReportRow[], accounts: Account[]): ReportRow[] {
  return rows.map((row) => {
    const currency = row.currency || accounts.find((account) => account.provider === row.provider && account.id === row.accountId)?.currency;
    return currency ? { ...row, currency } : row;
  });
}
