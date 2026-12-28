import { z } from 'zod';
import { fromLocalTime } from './conversions.js';
import { AdportError } from './errors.js';

const DAY_MS = 86_400_000, DEFAULT_DAYS = 7, MAX_TEXT = 400;
const time = z.iso.datetime({ offset: true });
/** The dates and paging that every change history shares. */
export const historyInput = {
  since: z.union([z.iso.date(), time]).optional().describe('First day in the time zone of the account, or a time with offset. Seven days before until when omitted'),
  until: z.union([z.iso.date(), time]).optional().describe('Last day, included, or a time with offset. Now when omitted'),
  limit: z.number().int().min(1).max(200).default(50),
  cursor: z.string().max(4200).optional(),
};
export const historyChange = z.object({
  time: z.string(), by: z.string(), with: z.string().optional(), change: z.string(),
  object: z.string().optional(), id: z.string().optional(), name: z.string().optional(), before: z.string().optional(), after: z.string().optional(),
});
export type HistoryChange = z.infer<typeof historyChange>;
export const historyOutput = z.object({ changes: z.array(historyChange), time_zone: z.string(), since: z.string(), until: z.string(), truncated: z.boolean(), next_cursor: z.string().optional() });
export type HistoryResult = z.infer<typeof historyOutput>;

/** A time as people in the ad account read it, such as 2026-12-23 05:59. */
export const historyTime = (at: number, timeZone: string): string => new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' }).format(at);
/** The first moment of a day in a time zone. That is midnight unless the clocks skip it. */
export const dayStart = (day: string, timeZone: string, plusDays = 0): number => fromLocalTime(new Date(Date.parse(`${day}T00:00:00Z`) + plusDays * DAY_MS).toISOString().slice(0, 19), timeZone);

/**
 * The period of a query in whole seconds, and where the last page stopped. The cursor carries the end of the period, so
 * changes that arrive between two pages cannot shift the list.
 */
export function historyWindow(tool: string, query: { since?: string; until?: string; cursor?: string }, timeZone: string, now = Date.now()): { since: number; until: number; position: string; cursor: (position: string | number) => string } {
  const resumed = query.cursor === undefined ? undefined : /^(\d{10})\.(.+)$/s.exec(query.cursor);
  if (resumed === null) throw new AdportError('INVALID_INPUT', `This cursor does not belong to ${tool}.`);
  const at = (value: string, plusDays: number) => value.length === 10 ? dayStart(value, timeZone, plusDays) : Date.parse(value);
  const until = resumed ? Number(resumed[1]) : Math.floor(Math.min(now, query.until ? at(query.until, 1) : now) / 1000);
  const since = Math.floor((query.since ? at(query.since, 0) : until * 1000 - DEFAULT_DAYS * DAY_MS) / 1000);
  if (since >= until) throw new AdportError('INVALID_INPUT', 'since must be before until, and in the past.');
  return { since, until, position: resumed?.[2] ?? '', cursor: position => `${until}.${position}` };
}

/** For platforms that return the whole period at once. The position is the number of changes already shown. */
export function historyPage(tool: string, rows: HistoryChange[], limit: number, window: ReturnType<typeof historyWindow>, timeZone: string): HistoryResult {
  if (window.position && !/^\d{1,7}$/.test(window.position)) throw new AdportError('INVALID_INPUT', `This cursor does not belong to ${tool}.`);
  const from = Number(window.position || 0), end = from + limit;
  return historyResult(rows.slice(from, end), rows.length > end ? window.cursor(end) : undefined, window, timeZone);
}

export const historyResult = (changes: HistoryChange[], next: string | undefined, { since, until }: { since: number; until: number }, timeZone: string): HistoryResult =>
  ({ changes, time_zone: timeZone, since: historyTime(since * 1000, timeZone), until: historyTime(until * 1000, timeZone), truncated: Boolean(next), ...(next ? { next_cursor: next } : {}) });

export interface HistoryField { name: string; before?: unknown; after?: unknown }
export interface HistoryFormat { timeZone: string; currency?: string; isMoney: (path: string[]) => boolean }

/** What happened, and both values as text. Of a setting that comes complete each time, only what differs is shown. */
export function historyDetails(object: string, verb: string, fields: HistoryField[], format: HistoryFormat): Pick<HistoryChange, 'change' | 'before' | 'after'> {
  const sides = fields.map(({ name, before, after }) => {
    const old = parts([name], before, format), current = parts([name], after, format), key = (part: Part) => `${part.label}\n${part.text}`;
    const oldKeys = new Set(old.map(key)), currentKeys = new Set(current.map(key));
    return { name, before: old.filter(part => !currentKeys.has(key(part))), after: current.filter(part => !oldKeys.has(key(part))) };
  }).filter(side => side.before.length || side.after.length);
  const single = sides.length === 1 && verb === 'changed', labels = sides.map(side => label(side.name));
  const join = (key: 'before' | 'after') => {
    const all = sides.flatMap(side => {
      const text = side[key].map(part => part.label ? `${part.label} ${part.text}` : part.text).join(', ');
      return text ? [single ? text : `${label(side.name)}: ${text}`] : [];
    }).join('; ');
    return all.length > MAX_TEXT ? `${all.slice(0, MAX_TEXT)}…` : all;
  };
  // "Campaign paused" already says that the status changed.
  const obvious = verb !== 'changed' && sides.every(side => side.name === 'status' && side.before.length), before = obvious ? '' : join('before'), after = obvious ? '' : join('after');
  return { change: `${object.charAt(0).toUpperCase()}${object.slice(1)} ${verb}${verb === 'changed' && labels.length && labels.length < 5 ? `: ${labels.join(', ')}` : ''}`, ...(before ? { before } : {}), ...(after ? { after } : {}) };
}

interface Part { label: string; text: string }
/** daily_budget_micros reads as "daily budget". */
const label = (name: string) => name.replace(/_micros?$/, '').replaceAll('_', ' ').toLowerCase();

function parts(path: string[], value: unknown, format: HistoryFormat): Part[] {
  if (Array.isArray(value)) {
    if (value.some(item => typeof item === 'object' && item !== null)) return value.flatMap(item => parts(path, item, format));
    const texts = value.map(item => plain(path, item, format)).filter(Boolean);
    return texts.length ? [{ label: path.slice(1).map(label).join(' '), text: texts.join(', ') }] : [];
  }
  if (typeof value === 'object' && value !== null) return Object.entries(value).flatMap(([key, item]) => parts([...path, key], item, format));
  const text = plain(path, value, format);
  return text ? [{ label: path.slice(1).map(label).join(' '), text }] : [];
}

/** Settings with a fixed choice come as constants such as LOWEST_COST. In any other field, people may have typed the capitals, for example a promo code. */
const SETTING = /(?:^|_)(?:status|type|strategy|goal|objective|billing_event|call_to_action|mode|pacing|constraint|window|placements?|platforms?|genders?)$/;

function plain(path: string[], value: unknown, { timeZone, currency, isMoney }: HistoryFormat): string {
  const name = path.at(-1)!;
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value).trim();
  if (/^\d+$/.test(text) && isMoney(path)) return historyMoney(Number(text), currency);
  if (/(?:^|_)(?:time|at|date)$/.test(name)) {
    const at = /^\d{13}$/.test(text) ? Number(text) : /^\d{4}-\d\d-\d\dT/.test(text) ? Date.parse(text) : NaN;
    if (!Number.isNaN(at)) return historyTime(at, timeZone);
  }
  return SETTING.test(name) && /^[A-Z][A-Z0-9_]{3,}$/.test(text) ? `${text.charAt(0)}${text.slice(1).replaceAll('_', ' ').toLowerCase()}` : text;
}

export const historyMoney = (micros: number, currency = ''): string => `${(micros / 1e6).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 6, useGrouping: false })} ${currency}`.trim();
