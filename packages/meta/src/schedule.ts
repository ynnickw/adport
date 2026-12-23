import { AdportError, type ReviewField } from '@adport/core';
import { z } from 'zod';
import type { MetaGraphClient } from './client.js';

/** The offset is required, so a time never depends on whose clock was meant. */
export const time = z.iso.datetime({ offset: true });
export interface Schedule { start_time?: string; end_time?: string | null }

const DAY_MS = 86_400_000;
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };

/** Rules Meta applies to every ad set. Copies have no dry run at Meta, so they are checked here. */
export function checkSchedule({ start_time, end_time }: Schedule, lifetimeBudget: boolean, now = Date.now()): void {
  if (!end_time) {
    if (lifetimeBudget) invalid('An ad set with a lifetime budget needs an end_time.');
    return;
  }
  const start = Math.max(start_time ? Date.parse(start_time) : now, now), end = Date.parse(end_time);
  if (end <= now) invalid('end_time is in the past.');
  if (end <= start) invalid('end_time must be after start_time.');
  if (end - start < DAY_MS) invalid('Meta needs at least 24 hours between start_time and end_time.');
}

export async function accountTimeZone(client: MetaGraphClient, account: string): Promise<string> {
  const { timezone_name } = await client.get<{ timezone_name?: string }>(`act_${account}`, { fields: 'timezone_name' });
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: timezone_name }).resolvedOptions().timeZone; } catch { return 'UTC'; }
}

export const showTime = (value: string, timeZone: string): string => new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(value));

/** In the ad account's own time zone, which is what Ads Manager shows. */
export function scheduleFields({ start_time, end_time }: Schedule, timeZone: string): ReviewField[] {
  const shown = (value: string) => `${showTime(value, timeZone)} (${timeZone})`;
  return [{ label: 'Start', after: start_time ? shown(start_time) : 'Right away' }, { label: 'End', after: end_time ? shown(end_time) : 'No end date' }];
}

/** A clock time such as 2026-12-20T14:30:00 in a time zone. The second round corrects days on which the clocks change. */
export function fromLocalTime(clock: string, timeZone: string): number {
  const wanted = Date.parse(`${clock}Z`);
  const offset = (at: number) => Date.parse(`${new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'medium' }).format(at).replace(' ', 'T')}Z`) - at;
  return wanted - offset(wanted - offset(wanted));
}
