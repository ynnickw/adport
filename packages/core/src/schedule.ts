import { z } from 'zod';
import { AdportError } from './errors.js';

/** Moments as platforms take them. The bounds turn away the other unit, which would be a date in 1970 or in the year 50000. */
export const unixMillis = z.number().int().min(1_000_000_000_000, 'Use Unix milliseconds, such as 1893456000000 for 1 January 2030').max(8_640_000_000_000_000).describe('Unix milliseconds');
export const unixSeconds = z.number().int().positive().max(9_999_999_999, 'Use Unix seconds, such as 1893456000 for 1 January 2030').describe('Unix seconds');

export interface DeliveryDates { start?: string | null; end?: string | null }

/** Preview lines for new delivery dates. Dates stay in the platform's own format and clock;
 * `time` only makes them comparable with `now`. */
export function scheduleChanges(input: {
  provider: string;
  /** For example "campaign 123". */
  entity: string;
  /** Whether the entity itself is enabled, regardless of its dates. */
  active: boolean;
  current: DeliveryDates;
  /** Undefined keeps the current date; a null end removes it. */
  change: DeliveryDates;
  time?: (value: string) => number;
  now?: number;
  /** Set when the platform reports the end itself, for example as a status. */
  ended?: boolean;
}): string[] {
  const { entity, current, change, time = Date.parse, now = Date.now() } = input;
  const start = change.start === undefined ? current.start : change.start;
  const end = change.end === undefined ? current.end : change.end;
  // An end given as a date includes that whole day.
  const endTime = (value: string) => time(value) + (value.length === 10 ? 86_399_000 : 0);
  if (start && end && endTime(end) <= time(start)) throw new AdportError('INVALID_INPUT', `${input.provider}: ${entity} must end after it starts`);
  const ended = input.ended ?? Boolean(current.end && endTime(current.end) <= now);
  const restarts = input.active && ended && (!end || endTime(end) > now) && (!start || time(start) <= now);
  return [
    ...(change.start === undefined ? [] : [`~ ${entity} start_time ${current.start ?? 'not set'} → ${change.start ?? 'not set'}`]),
    ...(change.end === undefined ? [] : [`~ ${entity} end_time ${current.end ?? 'no end date'} → ${change.end ?? 'no end date'}`]),
    ...(restarts ? [`! The ${entity.replace(/ \S+$/, '')} has ended but is still enabled. The new dates can restart delivery and spend immediately.`] : []),
  ];
}

/** Names children whose own end date stops them before their campaign. */
export function earlierEnds(children: Array<{ id: string; name?: string | null; end?: string | null }>, campaignEnd: string | null | undefined, label: string, tool: string, time: (value: string) => number = Date.parse): string[] {
  const earlier = children.filter(child => child.end && (!campaignEnd || time(child.end) < time(campaignEnd)));
  if (!earlier.length) return [];
  const names = earlier.slice(0, 5).map(child => `"${child.name ?? child.id}" (${child.id}, ends ${child.end})`).join(', ');
  return [`! ${earlier.length} ${label}(s) end before the campaign and stop then: ${names}${earlier.length > 5 ? ', …' : ''}. Change them with ${tool}.`];
}
