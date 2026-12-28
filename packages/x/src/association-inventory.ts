import { AdportError } from '@adport/core';

interface Page<T> { data: T[]; next_cursor?: string | null }

/** Rejects repeated IDs and cursors. Only an explicit null cursor proves that a list is complete. */
export function pageState(label: string, ids: string[], next: string | null | undefined, previous?: string) {
  if (new Set(ids).size !== ids.length || next && next === previous) throw new AdportError('PROVIDER_ERROR', `x: ${label} pagination repeated an ID or cursor`);
  return { truncated: next !== null, ...(next ? { next_cursor: next } : {}), ...(next === undefined || next === '' ? { notes: ['Native continuation marker is missing; completeness is unconfirmed.'] } : {}) };
}

/** Reads at most ten pages. A partial scan must never authorize a write. */
export async function completeInventory<T extends { id: string }>(
  readPage: (cursor: { cursor?: string }) => Promise<Page<T>>,
  options: { repeated: string; incomplete: string; refuse?: (row: T) => boolean },
): Promise<T[]> {
  const rows: T[] = [], ids = new Set<string>(), cursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = await readPage(cursor ? { cursor } : {});
    for (const row of result.data) {
      if (options.refuse?.(row) || ids.has(row.id)) throw new AdportError('PROVIDER_ERROR', options.repeated);
      ids.add(row.id);
      rows.push(row);
    }
    if (result.next_cursor === null) return rows;
    if (!result.next_cursor || cursors.has(result.next_cursor)) break;
    cursor = result.next_cursor;
    cursors.add(cursor);
  }
  throw new AdportError('PROVIDER_ERROR', options.incomplete);
}

/** Resource IDs that a failed write still reported. */
export function reportedIds(error: unknown): string[] {
  const ids = error instanceof AdportError ? (error.details as { resource_ids?: unknown } | null | undefined)?.resource_ids : undefined;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

/** Details of a failed write. The known IDs come first, then those that the error reported. */
export function failureDetails(error: unknown, known: string[]): Record<string, unknown> {
  const details = error instanceof AdportError && error.details && typeof error.details === 'object' ? error.details : {};
  return { ...details, resource_ids: [...new Set([...known, ...reportedIds(error)])] };
}

/** Unchanged parent budgets, so the policy caps still see the pools that a new association can spend. */
export function existingPools(currency: string, parents: Array<Record<string, unknown>>) {
  return parents.flatMap(parent => ['daily_budget_amount_local_micro', 'total_budget_amount_local_micro'].flatMap(key => {
    const amount = parent[key];
    return typeof amount === 'number' ? [{ target: `${parent.id} ${key} existing pool`, currency, fromMicros: amount, toMicros: amount }] : [];
  }));
}
