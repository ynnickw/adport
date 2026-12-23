import type { WritePreview } from '@adport/core';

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

export async function inParallel<T>(items: readonly T[], run: (item: T) => Promise<void>, parallel = 3): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: parallel }, async () => { for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item); }));
}
