import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AdportError, invalid } from './errors.js';
import { count, reasons, showNumber, type Table } from './people.js';
import type { ReviewField } from './tools/review.js';

/** Sales and leads that a person sends to an ad platform, from a CSV or a short list. Each platform adds its own data to match people. */
export interface Conversion {
  name: string; at: number;
  /** Set when only the day is known, so an ID made from the event stays the same. */
  day?: string;
  id?: string; value?: number; currency?: string; order_id?: string; content_ids?: string[]; content_type?: string; url?: string; customer: Record<string, string>;
}
export const MAX_FILE_CONVERSIONS = 20_000, MAX_CONVERSION_FILE_BYTES = 20 * 1024 * 1024;

export const currencyField = z.string().regex(/^[A-Za-z]{3}$/).transform(value => value.toUpperCase());
/** Fields that mean the same on every platform. */
export const conversionFields = {
  event_time: z.iso.datetime({ offset: true }).describe('When it happened, with offset'),
  value: z.number().nonnegative().optional().describe('In whole units of the currency, such as 49.90'), currency: currencyField.optional(), order_id: z.string().min(1).max(100).optional(),
  content_ids: z.array(z.string().min(1).max(100)).min(1).max(100).optional(), content_type: z.enum(['product', 'product_group']).optional(),
};
const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
/** Why the amount of an event cannot be sent, on any platform. */
export function moneyProblem({ value, currency }: Pick<Conversion, 'value' | 'currency'>): string | undefined {
  // Some platforms read an amount without a currency as US dollars.
  if (value !== undefined && !currency) return 'with a value but no currency';
  if (currency && !CURRENCIES.has(currency)) return `in a currency that does not exist (${currency})`;
  return undefined;
}
/** Platforms take "purchase" for a custom event that no ad set optimizes for. */
export function standardNames(names: readonly string[]): (value: string) => string {
  const known = new Map(names.map(name => [name.toLowerCase(), name]));
  return value => known.get(value.toLowerCase().replace(/[\s_-]/g, '')) ?? value;
}

export const CONVERSION_KEYS = ['event_name', 'event_time', 'event_id', 'value', 'currency', 'order_id', 'event_source_url'] as const;
export type ConversionKey = typeof CONVERSION_KEYS[number];
export const CONVERSION_HEADERS: Record<ConversionKey, readonly string[]> = {
  event_name: ['eventname', 'event', 'conversion', 'conversionname', 'ereignis'], event_time: ['eventtime', 'eventdate', 'time', 'timestamp', 'date', 'datetime', 'conversiontime', 'orderdate', 'purchasedate', 'createdat', 'paidat', 'datum', 'zeitpunkt', 'bestelldatum', 'kaufdatum'],
  event_id: ['eventid'], value: ['value', 'amount', 'revenue', 'total', 'conversionvalue', 'ordertotal', 'betrag', 'umsatz', 'summe'], currency: ['currency', 'currencycode', 'waehrung', 'wahrung'],
  order_id: ['orderid', 'ordernumber', 'order', 'transactionid', 'bestellnummer', 'bestellid', 'rechnungsnummer'], event_source_url: ['eventsourceurl', 'url', 'pageurl', 'landingpage'],
};

const SYMBOLS: Record<string, RegExp> = { '€': /^EUR$/, '£': /^GBP$/, $: /D$/ };
/** Amounts as people write them. "1.234" can be 1234 or 1.234, so it is not guessed. Another currency next to the amount is not ignored. */
export function amount(raw: string, money: string | undefined): number | undefined {
  const value = raw.replace(/[^\d.,-]/g, ''), unit = raw.replace(/[\d.,\s'’-]/g, '').toUpperCase();
  if (unit && unit !== money && !SYMBOLS[unit]?.test(money ?? '')) return undefined;
  const decimal = /^\d+(?:[.,]\d{1,2})?$/.test(value) ? value.replace(',', '.') : /^\d{1,3}(?:,\d{3})+\.\d{1,2}$/.test(value) ? value.replaceAll(',', '') : /^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(value) ? value.replaceAll('.', '').replace(',', '.') : undefined;
  return decimal === undefined ? undefined : Number(decimal);
}

// Kept between calls: creating a formatter is slow, and a file can have thousands of rows in one time zone.
let localFormat: { timeZone: string; format: Intl.DateTimeFormat } | undefined;
/** A clock time such as 2026-12-20T14:30:00 in a time zone. The second round corrects days on which the clocks change, and a time that the clocks skip moves forward by the same gap. */
export function fromLocalTime(clock: string, timeZone: string): number {
  if (localFormat?.timeZone !== timeZone) localFormat = { timeZone, format: new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'medium' }) };
  const { format } = localFormat, wanted = Date.parse(`${clock}Z`);
  const offset = (at: number) => Date.parse(`${format.format(at).replace(' ', 'T')}Z`) - at;
  const found = wanted - offset(wanted - offset(wanted));
  return Math.max(found, wanted - offset(found));
}
export const showTime = (value: string | number, timeZone: string): string => new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(value));
/** The name of a time zone if it is one, otherwise UTC. */
export function knownTimeZone(name: string | undefined): string {
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: name || 'UTC' }).resolvedOptions().timeZone; } catch { return 'UTC'; }
}

/** A time without an offset is meant in the time zone of the ad account. A day without a time counts from noon. */
export function moment(raw: string, timeZone: string, now: number): { at: number; day?: string } | undefined {
  const value = raw.trim();
  if (/^\d{10}$/.test(value)) return { at: Number(value) * 1000 };
  if (/^\d{13}$/.test(value)) return { at: Number(value) };
  const [, day, clock, offset] = /^(\d{4}-\d\d-\d\d|\d{1,2}\.\d{1,2}\.\d{4})(?:[T ,]+(\d\d:\d\d(?::\d\d)?)(?:\.\d+)? ?(Z|UTC|[+-]\d\d:?\d\d)?)?$/i.exec(value) ?? [];
  if (!day) return undefined;
  const [date, month, year] = day.split('.'), iso = month ? `${year}-${month.padStart(2, '0')}-${date!.padStart(2, '0')}` : day, seconds = clock?.length === 5 ? `${clock}:00` : clock;
  if (Number.isNaN(Date.parse(`${iso}T${seconds ?? '00:00:00'}Z`)) || new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) !== iso) return undefined;
  if (offset) {
    const at = Date.parse(`${iso}T${seconds}${/^(?:Z|UTC)$/i.test(offset) ? 'Z' : offset.replace(/^([+-]\d\d):?(\d\d)$/, '$1:$2')}`);
    return Number.isNaN(at) ? undefined : { at };
  }
  if (seconds) return { at: fromLocalTime(`${iso}T${seconds}`, timeZone) };
  const noon = fromLocalTime(`${iso}T12:00:00`, timeZone);
  return { at: noon <= now ? noon : fromLocalTime(`${iso}T00:00:00`, timeZone), day: iso };
}
/** * Reads each row of a file. `finish` adds what one platform needs, or says why it cannot take the row. A platform refuses a whole * request for one bad event, so rows with a problem are left out and counted. */
export function readConversions<K extends string, T extends Conversion>({ rows, columns, unused }: Table<K | ConversionKey>, options: {
  timeZone: string; now: number; defaults?: { event_name?: string; currency?: string }; name: (value: string) => string; finish: (event: Omit<Conversion, 'customer'>, cell: (key: K | ConversionKey) => string) => T | string;
}): { found: T[]; skipped: Map<string, number> } {
  const { timeZone, now, defaults = {}, name: standard, finish } = options;
  if (rows.length > MAX_FILE_CONVERSIONS) invalid(`A file can have up to ${showNumber(MAX_FILE_CONVERSIONS)} events. Split it.`);
  if (!columns.has('event_time')) invalid(`The file needs a column with the time of each event. It has: ${[...unused, ...columns.keys()].join(', ')}. Name it with columns, such as {"event_time": "Paid on"}.`);
  if (!columns.has('event_name') && !defaults.event_name) invalid('Say what happened: add a column event_name, or pass it in defaults, such as Purchase.');
  const found: T[] = [], skipped = new Map<string, number>();
  for (const cells of rows) {
    const cell = (key: K | ConversionKey) => { const index = columns.get(key); return index === undefined ? '' : cells[index]!.trim(); };
    const when = moment(cell('event_time'), timeZone, now), name = cell('event_name') ? standard(cell('event_name')) : defaults.event_name;
    if (!when) { count(skipped, 'without a clear time, such as 2026-12-20 14:30'); continue; }
    if (!name || name.length > 50) { count(skipped, 'without a usable event name'); continue; }
    const money = currencyField.safeParse(cell('currency') || defaults.currency), value = cell('value') ? amount(cell('value'), money.data) : undefined, url = z.url({ protocol: /^https?$/ }).safeParse(cell('event_source_url'));
    if (cell('value') && value === undefined) { count(skipped, 'with a value that is not clear, such as 1.234'); continue; }
    const event = { name, ...when, ...(cell('event_id') ? { id: cell('event_id') } : {}), ...(value === undefined ? {} : { value }), ...(money.success ? { currency: money.data } : {}), ...(cell('order_id') ? { order_id: cell('order_id') } : {}), ...(url.success ? { url: url.data } : {}) };
    const result = finish(event, cell);
    if (typeof result === 'string') count(skipped, result); else found.push(result);
  }
  if (!found.length) invalid(`No event in the file can be sent: ${reasons(skipped)}.`);
  return { found, skipped };
}

/** What a person has to know before they send conversions, whatever the platform. */
export function conversionReview(found: readonly Conversion[], timeZone: string): { names: Map<string, number>; fields: ReviewField[] } {
  const names = new Map<string, number>(), values = new Map<string, number>(), times = found.map(item => item.at), first = times.reduce((a, b) => Math.min(a, b)), last = times.reduce((a, b) => Math.max(a, b));
  for (const item of found) { count(names, item.name); if (item.currency && item.value) count(values, item.currency, item.value); }
  return { names, fields: [
    { label: 'Events', after: [...names].map(([key, value]) => `${showNumber(value)} ${key}`).join(', ') },
    ...(values.size ? [{ label: 'Total value', after: [...values].map(([key, value]) => `${value.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${key}`).join(', ') }] : []),
    { label: 'Happened', after: `${first === last ? showTime(first, timeZone) : `${showTime(first, timeZone)} to ${showTime(last, timeZone)}`} (${timeZone})` },
  ] };
}

/** Which of the labelled keys the events carry, without their values. */
export function matchedBy(events: readonly unknown[], labels: Readonly<Record<string, string>>): ReviewField {
  const used = new Set<string>();
  const read = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) { if (item !== undefined) used.add(key); read(item); }
  };
  read(events);
  const names = [...new Set(Object.entries(labels).filter(([key]) => used.has(key)).map(([, label]) => label))].join(', ');
  return { label: 'Matched by', after: names ? names.charAt(0).toUpperCase() + names.slice(1) : 'No customer data' };
}

export const contentHash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Events without an ID get one from their content, so the same list sent twice is recognized. Equal rows are numbered. */
export function conversionIds<T extends Conversion>(events: readonly T[], identity: (event: T) => unknown): string[] {
  const seen = new Map<string, number>();
  return events.map(event => {
    if (event.id) return event.id;
    const base = contentHash(identity(event)).slice(0, 32);
    count(seen, base);
    return `adport-${base}${seen.get(base)! > 1 ? `-${seen.get(base)}` : ''}`;
  });
}

/** A platform can accept a request and still leave some of its events out. */
export const leftOutWarnings = (platform: string, received: number, sent: number): string[] => received < sent ? [`${platform} took ${showNumber(received)} of ${showNumber(sent)} events.`] : [];

/** Sends the events in parts. `send` returns how many the platform took. `next` says what to do after a stop when the platform may count an event twice. */
export async function sendConversions<T>(platform: string, sourceId: string, events: readonly T[], size: number, send: (part: T[], start: number) => Promise<number>, next?: (received: number) => string): Promise<number> {
  let received = 0;
  for (let start = 0; start < events.length; start += size) {
    try { received += await send(events.slice(start, start + size), start); } catch (error) {
      throw new AdportError('PROVIDER_ERROR', `${platform} received ${showNumber(received)} of ${showNumber(events.length)} events, then stopped: ${error instanceof AdportError ? error.message : `The connection to ${platform} was interrupted.`}\n  ${next?.(received) ?? `Correct the problem and send the same events again within 48 hours. Each one has an ID, so ${platform} keeps only the first copy.`}`, { resourceIds: [sourceId], events_received: received });
    }
  }
  return received;
}
