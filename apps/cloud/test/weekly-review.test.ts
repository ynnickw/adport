import { expect, it } from 'vitest';
import { compareAccounts, comparisonWindows } from '@/lib/dashboard/comparison';

it('uses seven complete UTC dates on either side and excludes the day of the change', () => {
  const changed = new Date('2026-12-12T23:59Z');
  expect(comparisonWindows(new Date('2026-12-19T23:59Z'), changed).ready).toBe(false);
  expect(comparisonWindows(new Date('2026-12-20'), changed)).toEqual({
    before: { start: '2026-12-05', end: '2026-12-11' },
    after: { start: '2026-12-13', end: '2026-12-19' },
    ready: true, available: '2026-12-20',
  });
  expect(comparisonWindows(new Date('2026-01-01')).before.start).toBe('2025-12-18');
});

it('separates accounts and currencies, computes weighted CPA and preserves missing conversions', () => {
  const row = { provider: 'google', accountId: 'a', currency: 'EUR', entity: { level: 'campaign' as const, name: 'A', id: '1' }, metrics: { spend: 30, conversions: 2 } };
  const result = compareAccounts([row], [row, { ...row, metrics: { spend: 20, conversions: 0 } },
    { ...row, currency: 'USD' }, { ...row, provider: 'meta' }, { ...row, accountId: 'b', metrics: { spend: 10 } }]);
  expect(result).toHaveLength(4);
  expect(result[0]?.current.cpa).toBe(25);
  expect(result[0]?.flags).toHaveLength(1);
  expect(result[3]?.current.conversions).toBeNull();
  expect(result[3]?.previous.spend).toBeNull();
  expect(result[3]?.flags).toHaveLength(0);
});
