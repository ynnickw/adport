import { describe, expect, it } from 'vitest';
import { earlierEnds, scheduleChanges } from '../src/index.js';

const now = Date.parse('2026-12-23T00:00:00Z');
const base = { provider: 'test', entity: 'campaign 1', active: true, now };

describe('scheduleChanges', () => {
  it('reports only the supplied dates and shows a removed end date', () => {
    expect(scheduleChanges({ ...base, current: { start: '2026-12-01', end: '2026-12-31' }, change: { end: null } }))
      .toEqual(['~ campaign 1 end_time 2026-12-31 → no end date']);
    expect(scheduleChanges({ ...base, current: {}, change: { start: '2027-01-01' } })).toEqual(['~ campaign 1 start_time not set → 2027-01-01']);
  });
  it('rejects an end before the kept start, but accepts a one-day schedule', () => {
    expect(() => scheduleChanges({ ...base, current: { start: '2027-01-10' }, change: { end: '2027-01-09' } })).toThrow('test: campaign 1 must end after it starts');
    expect(scheduleChanges({ ...base, current: { start: '2027-01-10' }, change: { end: '2027-01-10' } })).toHaveLength(1);
  });
  it('warns only when an enabled, ended entity would run again now', () => {
    const ended = { start: '2026-12-01', end: '2026-12-10' };
    expect(scheduleChanges({ ...base, current: ended, change: { end: '2027-01-31' } })[1]).toMatch(/^! The campaign has ended but is still enabled/);
    expect(scheduleChanges({ ...base, current: ended, change: { end: null } })).toHaveLength(2);
    expect(scheduleChanges({ ...base, active: false, current: ended, change: { end: '2027-01-31' } })).toHaveLength(1);
    expect(scheduleChanges({ ...base, current: ended, change: { start: '2027-01-10', end: '2027-01-31' } })).toHaveLength(2);
    // The end day itself still counts.
    expect(scheduleChanges({ ...base, current: { end: '2026-12-23' }, change: { end: '2027-01-31' } })).toHaveLength(1);
  });
});

describe('earlierEnds', () => {
  it('names children that stop before the campaign', () => {
    const children = [{ id: '1', name: 'Short', end: '2026-12-10T00:00:00Z' }, { id: '2', name: 'Open', end: null }, { id: '3', name: 'Long', end: '2027-02-01T00:00:00Z' }];
    expect(earlierEnds(children, '2027-01-31T00:00:00Z', 'ad group', 'set_dates')).toEqual(['! 1 ad group(s) end before the campaign and stop then: "Short" (1, ends 2026-12-10T00:00:00Z). Change them with set_dates.']);
    expect(earlierEnds(children, null, 'ad group', 'set_dates')[0]).toContain('! 2 ad group(s)');
    expect(earlierEnds(children, '2026-12-01T00:00:00Z', 'ad group', 'set_dates')).toEqual([]);
  });
});
