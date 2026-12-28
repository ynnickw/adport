import { isRecord } from './json.js';
import type { BudgetDelta } from './provider.js';

/** Finds a matching field at any depth of a native API body. */
export function hasField(value: unknown, pattern: RegExp): boolean {
  if (Array.isArray(value)) return value.some(item => hasField(item, pattern));
  return isRecord(value) && Object.entries(value).some(([key, child]) => pattern.test(key) || hasField(child, pattern));
}

/** Collects positive amounts for the budget caps. microsPerUnit converts the platform's unit. */
export function collectBudgets(value: unknown, isBudget: (key: string) => boolean, microsPerUnit: number, path = 'body'): BudgetDelta[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => collectBudgets(item, isBudget, microsPerUnit, `${path}[${index}]`));
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const target = `${path}.${key}`;
    const amount = isBudget(key) && (typeof child === 'number' || typeof child === 'string') ? Number(child) : 0;
    const nested = collectBudgets(child, isBudget, microsPerUnit, target);
    return Number.isFinite(amount) && amount > 0 ? [{ target, toMicros: Math.round(amount * microsPerUnit) }, ...nested] : nested;
  });
}

/** Collects the distinct IDs under matching fields of a native API response. */
export function collectIds(value: unknown, pattern: RegExp): string[] {
  const visit = (item: unknown): string[] => {
    if (Array.isArray(item)) return item.flatMap(visit);
    if (!isRecord(item)) return [];
    return Object.entries(item).flatMap(([key, child]) => {
      if (!pattern.test(key)) return visit(child);
      if (Array.isArray(child)) return child.flatMap(id => isRecord(id) ? visit(id) : id === null ? [] : [String(id)]);
      return typeof child === 'string' || typeof child === 'number' ? [String(child)] : [];
    });
  };
  return [...new Set(visit(value))];
}
