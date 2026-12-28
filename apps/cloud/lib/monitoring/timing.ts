import type { AlertWindow, DateRange, ReportFrequency } from '@adport/core';

// Shared by the form previews and the scheduled runner.
export const DAY = 86_400_000, HOUR = 3_600_000;
/** Platforms publish the last hours of a day late, so a day only counts as complete a few hours after it ends. */
const SETTLE_MS = 3 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function isTimeZone(value: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(value)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
}

/**
 * "26 Dec, 02:46 UTC". Pass the time zone of the item or project, so server and browser agree and the hour matches
 * its schedule. Date and time are formatted apart, because Safari joins them with "at" and the server with a comma.
 */
export function dateAndTime(value: string, timeZone: string): string {
  const at = new Date(value);
  const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone }).format(at);
  return `${date}, ${new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone, timeZoneName: 'short' }).format(at)}`;
}

/** The calendar date in a time zone, as UTC midnight milliseconds for date arithmetic. */
function localDay(now: Date, timeZone: string): number {
  return Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now));
}

export function alertRange(window: AlertWindow, delayDays: number, now: Date, timeZone: string): DateRange {
  if (window === 'today') { const today = iso(localDay(now, timeZone)); return { start: today, end: today }; }
  const end = localDay(new Date(now.getTime() - SETTLE_MS), timeZone) - (1 + delayDays) * DAY;
  return { start: iso(end - (Number.parseInt(window, 10) - 1) * DAY), end: iso(end) };
}

export interface ScheduleTiming { frequency: ReportFrequency; weekday: number | null; dayOfMonth: number | null; hour: number; timeZone: string }

function zonedTime(day: number, hour: number, timeZone: string): Date {
  const wall = day + hour * HOUR;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const offset = (at: number) => {
    const p = Object.fromEntries(parts.formatToParts(at).map(part => [part.type, part.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - Math.floor(at / 60_000) * 60_000;
  };
  // Twice, because the first guess can sit on the other side of a daylight saving change.
  const run = wall - offset(wall - offset(wall));
  // When the clocks skip midnight, that is still the previous day. The day then starts when they change.
  return new Date(localDay(new Date(run), timeZone) < day ? wall - offset(run) : run);
}

/** The first occurrence strictly after a moment. Missed occurrences are skipped, not replayed. */
export function nextRun(schedule: ScheduleTiming, after: Date): Date {
  const first = localDay(after, schedule.timeZone);
  for (let index = 0; index <= 62; index++) {
    const day = first + index * DAY, date = new Date(day);
    if (schedule.frequency === 'weekly' && (date.getUTCDay() || 7) !== schedule.weekday) continue;
    if (schedule.frequency === 'monthly' && date.getUTCDate() !== schedule.dayOfMonth) continue;
    const run = zonedTime(day, schedule.hour, schedule.timeZone);
    if (run > after) return run;
  }
  throw new Error('The report schedule has no next occurrence.');
}

/** Complete periods only, taken from the occurrence rather than the time a retry happens to run. */
export function reportPeriod(frequency: ReportFrequency, scheduledFor: Date, timeZone: string): { before: DateRange; after: DateRange } {
  const today = localDay(scheduledFor, timeZone);
  if (frequency === 'monthly') {
    const date = new Date(today), month = (offset: number) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1);
    return { before: { start: iso(month(-2)), end: iso(month(-1) - DAY) }, after: { start: iso(month(-1)), end: iso(month(0) - DAY) } };
  }
  const days = frequency === 'weekly' ? 7 : 1;
  return {
    before: { start: iso(today - 2 * days * DAY), end: iso(today - (days + 1) * DAY) },
    after: { start: iso(today - days * DAY), end: iso(today - DAY) },
  };
}
