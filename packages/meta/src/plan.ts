import { AdportError, type WritePreview } from '@adport/core';
import type { MetaGraphClient } from './client.js';

type Row = Record<string, unknown>;

/** Meta budgets are minor currency units (cents); the policy engine speaks micros. */
export const CENTS_TO_MICROS = 10_000;
/** Offset 1 in Meta's currency reference, checked 2026-12-23: one unit in the API is one whole unit of money. */
export const OFFSET_ONE_CURRENCIES: ReadonlySet<string> = new Set(['CLP', 'COP', 'CRC', 'HUF', 'IDR', 'ISK', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);

export interface WritePlan extends Omit<WritePreview, 'serverValidated'> {
  execute: (validateOnly: boolean) => Promise<string[]>;
  serverValidated?: boolean;
  /** One request that changes one existing object. Meta limits how often that may happen. */
  edit?: boolean;
  /** Many requests. Meta checked them for the preview, so an approved change is not checked a second time. */
  bulk?: boolean;
  resultDetails?: () => Record<string, unknown>;
  resultWarnings?: () => string[];
}

/** Every ad set that still exists. Meta refuses the whole request when DELETED is asked for too (code 100/1815001, live on 2026-12-23). */
export const EXISTING_AD_SETS = JSON.stringify(['ACTIVE', 'ARCHIVED', 'CAMPAIGN_PAUSED', 'IN_PROCESS', 'PAUSED', 'WITH_ISSUES']);

export const PAUSED_BY_POLICY = 'status coerced to PAUSED by policy (paused_creation)';

export const count = (value: number, one: string) => `${value} ${one}${value === 1 ? '' : 's'}`;

export async function inParallel<T>(items: readonly T[], run: (item: T) => Promise<void>, parallel = 3): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: parallel }, async () => { for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item); }));
}

/** Every row of an edge, up to 50 pages of 100. A scan that stops at that limit is not complete, so it proves no absence. */
export async function inventory(client: MetaGraphClient, path: string, params: Record<string, string>, noun = 'inventory', valid = (row: Row) => typeof row.id === 'string' && row.id !== ''): Promise<{ rows: Row[]; complete: boolean }> {
  const rows: Row[] = [], cursors = new Set<string>(), ids = new Set<unknown>();
  let after: string | undefined;
  for (let pageNumber = 0; pageNumber < 50; pageNumber++) {
    const page = await client.getPage<Row>(path, { ...params, limit: '100', ...(after ? { after } : {}) });
    if (page.rows.length > 100) throw new AdportError('PROVIDER_ERROR', `Meta returned an oversized ${noun} page.`);
    for (const value of page.rows) {
      if (!valid(value) || ids.has(value.id)) throw new AdportError('PROVIDER_ERROR', `Meta returned an invalid or repeated ${noun} ID.`);
      ids.add(value.id); rows.push(value);
    }
    if (!page.next_cursor) return { rows, complete: true };
    if (cursors.has(page.next_cursor)) throw new AdportError('PROVIDER_ERROR', `Meta repeated ${noun === 'inventory' ? 'an' : 'a'} ${noun} cursor.`);
    cursors.add(page.next_cursor); after = page.next_cursor;
  }
  return { rows, complete: false };
}
