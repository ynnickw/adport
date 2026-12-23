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
  resultDetails?: () => Record<string, unknown>;
  resultWarnings?: () => string[];
}

export const PAUSED_BY_POLICY = 'status coerced to PAUSED by policy (paused_creation)';
