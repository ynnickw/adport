import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { amount, CONVERSION_HEADERS, fromLocalTime, moment, sendConversions } from '../src/conversions.js';
import { dayStart, historyTime } from '../src/history.js';
import { readTable } from '../src/people.js';
import { collectConversions, type ConversionPayload, type ConversionPlatform, conversionPreview } from '../src/conversion-sender.js';
import { PolicyEngine } from '../src/policy/engine.js';
import { DEFAULT_POLICY } from '../src/policy/policy.js';
import type { AdProvider, WriteOperation } from '../src/provider.js';
import type { MediaResolver } from '../src/media.js';

const NOW = '2026-12-23T10:00:00Z';
describe('times and amounts in a file', () => {
  it.each([
    ['2026-12-22T14:30:00Z', '2026-12-22T14:30:00Z'], ['2026-12-22 14:30:00 +0100', '2026-12-22T13:30:00Z'], ['2026-12-22T14:30:00.123-05:00', '2026-12-22T19:30:00Z'], ['2026-12-22 14:30', '2026-12-22T13:30:00Z'], ['22.12.2026, 14:30', '2026-12-22T13:30:00Z'],
    ['1766410200', '2025-12-22T13:30:00Z'], ['1766410200000', '2025-12-22T13:30:00Z'], ['2026-07-01 12:00', '2026-07-01T10:00:00Z'], ['2026-12-22', '2026-12-22T11:00:00Z', '2026-12-22'], ['2.1.2026', '2026-01-02T11:00:00Z', '2026-01-02'], ['23.12.2026', '2026-12-22T23:00:00Z', '2026-12-23'],
    ['12/11/2026', undefined], ['2026-02-30', undefined], ['2026-12-22 25:00', undefined], ['2026-12-22T14:30:00+25:30', undefined], ['2026-12-22 14:30 +9900', undefined],
  ])('reads the time "%s"', (raw, at, day?: string) => { expect(moment(raw, 'Europe/Berlin', Date.parse(NOW))).toEqual(at ? { at: Date.parse(at), ...(day ? { day } : {}) } : undefined); });

  it.each([['49.90', 49.9], ['49,90 €', 49.9], ['EUR 1.234,56', 1234.56], ['1,234.56', 1234.56], ["1'234.50 eur", 1234.5], ['1\u00a0200', 1200], ['1.234', undefined], ['1,234', undefined], ['-5', undefined], ['free', undefined], ['49.90 USD', undefined], ['$49.90', undefined]])('reads the amount "%s" in euros', (raw, value) => { expect(amount(raw, 'EUR')).toBe(value); });
});

describe('days on which the clocks change', () => {
  it.each([
    ['America/Santiago', '2026-09-06', '2026-09-06T04:00:00Z', '01:00'], ['America/Havana', '2026-03-08', '2026-03-08T05:00:00Z', '01:00'], ['Atlantic/Azores', '2026-03-29', '2026-03-29T01:00:00Z', '01:00'], ['Africa/Cairo', '2026-04-24', '2026-04-23T22:00:00Z', '01:00'],
    ['America/Havana', '2026-11-01', '2026-11-01T04:00:00Z', '00:00'], ['Europe/Berlin', '2026-03-29', '2026-03-28T23:00:00Z', '00:00'],
  ])('starts the day in %s on %s at its first moment', (zone, day, at, clock) => {
    expect(new Date(dayStart(day, zone)).toISOString()).toBe(new Date(at).toISOString());
    expect(historyTime(dayStart(day, zone), zone)).toBe(`${day} ${clock}`);
  });
  it.each([['America/New_York', '2026-03-08T02:30:00', '2026-03-08T07:30:00Z'], ['Europe/Berlin', '2026-03-29T02:30:00', '2026-03-29T01:30:00Z'], ['Europe/Berlin', '2026-10-25T01:30:00', '2026-10-24T23:30:00Z']])('reads %s %s', (zone, clock, at) => {
    expect(fromLocalTime(clock, zone)).toBe(Date.parse(at));
  });
});

describe('the header row of a conversion file', () => {
  const read = (csv: string) => readTable(new TextEncoder().encode(csv), CONVERSION_HEADERS);
  it.each(['Purchase,2026-12-20 10:00,49.90', 'Mary,20.12.2026', 'Mary,2026-12-20T10:00:00+01:00', 'Mary,20 Dec 2026', 'Mary,1766410200', 'Mary,"€1,234.56"'])('misses in "%s"', csv => {
    expect(() => read(csv)).toThrow('The first row of the file contains data.');
  });
  it('can have unusual names', () => {
    expect(read('Paid on,2025/2026 revenue,1st order,Umsatz 01.01.2026,2025-12,\n1,2,3,4,5,6').unused).toEqual(['Paid on', '2025/2026 revenue', '1st order', 'Umsatz 01.01.2026', '2025-12', '']);
  });
});

describe('sending conversions', () => {
  const stop = (_part: number[], start: number) => start ? Promise.reject(new Error('socket')) : Promise.resolve(2);
  it('says how far it came and what to do next', async () => {
    await expect(sendConversions('TikTok', '7', [1, 2, 3], 2, stop)).rejects.toMatchObject({ message: expect.stringMatching(/^TikTok received 2 of 3 events, then stopped: The connection to TikTok was interrupted\.\n.*within 48 hours/), details: { resourceIds: ['7'], events_received: 2 } });
    await expect(sendConversions('LinkedIn', '7', [1, 2, 3], 2, stop, count => `Send the events after number ${count}.`)).rejects.toThrow(/interrupted\.\n {2}Send the events after number 2\.$/);
  });
});

describe('approving a file with conversions', () => {
  const DAY_MS = 86_400_000, home = mkdtempSync(path.join(os.tmpdir(), 'adport-conversions-'));
  beforeEach(() => { vi.stubEnv('ADPORT_HOME', home); vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) }); });
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); rmSync(home, { recursive: true, force: true }); });

  const platform: ConversionPlatform = { id: 'mock', label: 'Mock', batch: 100, hashed: ['email'], plain: {}, names: value => value, namesHelp: '' };
  const payload: ConversionPayload = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64), defaults: { event_name: 'Purchase', currency: 'EUR' } };
  const op: WriteOperation = { tool: 'mock_send_conversion_events', provider: 'mock', accountId: '1', kind: 'create', payload: { ...payload } };
  const setup = (row: string) => {
    const media = { read: async () => ({ bytes: new TextEncoder().encode(`email,date,value\na@example.com,2026-12-22T10:00:00Z,10\nb@example.com,${row}\n`) }) } as unknown as MediaResolver;
    const applyWrite = vi.fn(async () => ({ applied: true, resourceIds: ['7'] }));
    const provider = { id: 'mock', listAccounts: async () => [], applyWrite, previewWrite: async () => {
      const now = Date.now(), collected = await collectConversions(platform, payload, { media, timeZone: 'UTC', now, problem: ({ at }) => at > now + 60_000 ? 'in the future' : at < now - 7 * DAY_MS ? 'older than 7 days' : undefined });
      return { ...conversionPreview(platform, { account: '1', sourceId: '7', source: 'Shop', timeZone: 'UTC', collected }), serverValidated: false };
    } } as unknown as AdProvider;
    return { provider, applyWrite, engine: new PolicyEngine(DEFAULT_POLICY) };
  };

  it.each([['can be sent only by then', '2026-12-23T10:10:00Z,5000', 1], ['is too old by then', '2026-12-16T10:05:00Z,20', 2]])('asks for a new preview when a row %s', async (_name, row, count) => {
    const { provider, applyWrite, engine } = setup(row), { pendingOperationId, preview } = await engine.validate(provider, op);
    expect(preview.summary).toContain(`Send ${count} conversion event`);
    vi.setSystemTime(new Date('2026-12-23T10:12:00Z'));
    await expect(engine.apply(provider, op, pendingOperationId)).rejects.toMatchObject({ code: 'PENDING_MISMATCH' });
    expect(applyWrite).not.toHaveBeenCalled();
  });

  it('sends the approved events while no row crosses a limit', async () => {
    const { provider, applyWrite, engine } = setup('2026-12-21T10:00:00Z,20'), { pendingOperationId } = await engine.validate(provider, op);
    vi.setSystemTime(new Date('2026-12-23T10:12:00Z'));
    await engine.apply(provider, op, pendingOperationId);
    expect(applyWrite).toHaveBeenCalledOnce();
  });
});
