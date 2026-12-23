import { describe, expect, it } from 'vitest';
import { amount, moment } from '../src/conversions.js';

const NOW = '2026-12-23T10:00:00Z';
describe('times and amounts in a file', () => {
  it.each([
    ['2026-12-22T14:30:00Z', '2026-12-22T14:30:00Z'], ['2026-12-22 14:30:00 +0100', '2026-12-22T13:30:00Z'], ['2026-12-22T14:30:00.123-05:00', '2026-12-22T19:30:00Z'], ['2026-12-22 14:30', '2026-12-22T13:30:00Z'], ['22.12.2026, 14:30', '2026-12-22T13:30:00Z'],
    ['1766410200', '2025-12-22T13:30:00Z'], ['1766410200000', '2025-12-22T13:30:00Z'], ['2026-07-01 12:00', '2026-07-01T10:00:00Z'], ['2026-12-22', '2026-12-22T11:00:00Z', '2026-12-22'], ['2.1.2026', '2026-01-02T11:00:00Z', '2026-01-02'], ['23.12.2026', '2026-12-22T23:00:00Z', '2026-12-23'],
    ['12/11/2026', undefined], ['2026-02-30', undefined], ['yesterday', undefined], ['2026-12-22 25:00', undefined],
  ])('reads the time "%s"', (raw, at, day?: string) => { expect(moment(raw, 'Europe/Berlin', Date.parse(NOW))).toEqual(at ? { at: Date.parse(at), ...(day ? { day } : {}) } : undefined); });

  it.each([['49.90', 49.9], ['49,90 €', 49.9], ['EUR 1.234,56', 1234.56], ['1,234.56', 1234.56], ["1'234.50 eur", 1234.5], ['1\u00a0200', 1200], ['1.234', undefined], ['1,234', undefined], ['-5', undefined], ['free', undefined], ['49.90 USD', undefined], ['$49.90', undefined]])('reads the amount "%s" in euros', (raw, value) => { expect(amount(raw, 'EUR')).toBe(value); });
});
