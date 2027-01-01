import { expect, it } from 'vitest';
import { compareChange, campaignChanges, compareAccounts, compareCurrencies, comparisonWindows, percentChange, precedingRange } from '@/lib/dashboard/comparison';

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

it('compares the same number of inclusive dates across leap days and year boundaries', () => {
  expect(precedingRange({ start: '2024-03-01', end: '2024-03-02' })).toEqual({ start: '2024-02-28', end: '2024-02-29' });
  expect(precedingRange({ start: '2026-01-01', end: '2026-01-01' })).toEqual({ start: '2025-12-31', end: '2025-12-31' });
  expect(percentChange(15, 0)).toBeNull();
  expect(percentChange(null, 100)).toBeNull();
  expect(percentChange(0, 8)).toBe('-100%');
});

const campaign = (id: string, spend: number, conversions: number, status = 'ENABLED', currency = 'EUR') => ({
  provider: 'google', accountId: 'shop', currency, entity: { level: 'campaign' as const, id, name: id, status }, metrics: { spend, conversions },
});

it('uses campaign identity, ranks material shifts and filters tiny and paused campaigns', () => {
  const before = [campaign('main',840,40),campaign('small',4,10),campaign('paused',100,20),campaign('steady',90,1)];
  const after = [campaign('main',990,10),campaign('small',5,1),campaign('paused',200,1,'PAUSED'),campaign('steady',100,1)];
  expect(campaignChanges(before,after)).toMatchObject([{ name:'main', previous:{ cpa:21 }, current:{ cpa:99 }, metric:'cpa' }]);
  expect(campaignChanges(before,[{...after[0]!,accountId:'other'}])).toEqual([]);
  expect(campaignChanges(before,[campaign('main',840,0)])).toMatchObject([{ metric:'conversions' }]);
  expect(campaignChanges(before,[campaign('main',840,5,'ACTIVE','USD')])).toEqual([]);
});

it('caps changes, separates currencies and calculates blended cost per conversion', () => {
  const rows = [1,2,3,4].map(i => campaign(String(i), i * 100, 1));
  const totals = compareCurrencies(rows, [...rows.map(row => ({...row,metrics:{ ...row.metrics, conversions:2 }})),campaign('u',20,1,'ACTIVE','USD')]);
  expect(totals).toHaveLength(2);
  expect(totals[0]?.current.cpa).toBe(125);
  expect(totals[0]?.changes.map(c => c.name)).toEqual(['4','3','2']);
  expect(totals[1]?.previous.spend).toBeNull();
});

it('compares a renamed campaign by ID within its account, including a paused week and missing conversions', () => {
  const row = { ...campaign('77', 40, 4), accountId: '1234567890' };
  const after = { ...row, entity: { ...row.entity, name: 'Renamed', status: 'PAUSED' }, metrics: { spend: 0 } };
  const other = { ...row, entity: { ...row.entity, id: '78' } };
  const rows = [other, row];
  expect(compareChange(rows, [other, after], '77')).toMatchObject({
    campaign: { id: '77', name: 'Renamed' },
    groups: [{ previous: { spend: 40 }, current: { spend: 0, conversions: null } }],
  });
  expect(compareChange(rows, [other, after], null)).toMatchObject({
    campaign: null, groups: [{ previous: { spend: 80 } }],
  });
  for (const period of [[other], [row, row], [{ ...row, provider: 'meta' }], [{ ...row, accountId: 'other' }], [{ ...row, currency: 'USD' }], [{ ...row, currency: '' }]]) {
    expect(compareChange([row], period, '77').campaign).toBeNull();
    expect(compareChange(period, [row], '77').campaign).toBeNull();
  }
});
