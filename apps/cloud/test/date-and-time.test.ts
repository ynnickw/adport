import { afterEach, expect, it, vi } from 'vitest';
import { dateAndTime } from '@/lib/monitoring/timing';

afterEach(() => { vi.restoreAllMocks(); });

it('writes date and time the same way in every browser', () => {
  expect(dateAndTime('2026-12-26T02:46:00Z', 'UTC')).toBe('26 Dec, 02:46 UTC');
  expect(dateAndTime('2026-12-25T23:46:00Z', 'Europe/Berlin')).toBe('26 Dec, 00:46 CET');
  // Browsers join a date and a time differently, so one format never holds both.
  const formats = vi.spyOn(Intl, 'DateTimeFormat');
  dateAndTime('2026-12-26T02:46:00Z', 'UTC');
  expect(formats.mock.calls.some(([, options]) => options?.day && options.hour)).toBe(false);
});
