import { z } from 'zod';
import { CONVERSION_HEADERS, CONVERSION_KEYS, MAX_CONVERSION_FILE_BYTES, contentHash, conversionFields, conversionReview, currencyField, readConversions, type Conversion } from './conversions.js';
import { AdportError } from './errors.js';
import type { MediaResolver, MediaSource } from './media.js';
import { PERSON_HEADERS, PERSON_LABELS, countryCodeField, fileFields, fromFile, hashed, personField, readTable, reasons } from './people.js';
import type { WritePreview } from './provider.js';
import type { ReviewField } from './tools/review.js';

/** What platforms with a simple conversions endpoint have in common: the request, the CSV, the checks and the approval card. */
type HashedKey = 'email' | 'phone' | 'external_id';
interface PlainKey { label: string; headers: readonly string[]; value: z.ZodType<string>; about?: string }
export interface ConversionPlatform {
  id: string; label: string; batch: number;
  /** Personal data that is hashed. */
  hashed: readonly HashedKey[];
  /** Data that goes to the platform as it is, such as click IDs. */
  plain: Record<string, PlainKey>;
  /** The form of a phone number before it is hashed. Digits only unless given. */
  phone?: (digits: string) => string;
  names: (value: string) => string;
  namesHelp: string;
}

const text = (max: number) => z.string().trim().min(1).max(max);
export const conversionText = (label: string, header: string, about?: string, max = 1000): PlainKey => ({ label, headers: [header], value: text(max), about });
export const BROWSER_DATA: Record<'ip_address' | 'user_agent', PlainKey> = {
  ip_address: { label: 'IP address', headers: ['ip', 'ipaddress', 'clientipaddress'], value: z.union([z.ipv4(), z.ipv6()]) },
  user_agent: { label: 'browser', headers: ['useragent', 'clientuseragent'], value: text(1000) },
};

const simple = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** People and agents name the same event differently on each platform. Unknown names stay as they are. */
export function conversionNames(names: readonly string[], others: Record<string, string> = {}): (value: string) => string {
  const known = new Map([...names.map(name => [simple(name), name] as const), ...Object.entries(others)]);
  return value => known.get(simple(value)) ?? value;
}

/** Events come from one place: a file with its hash, or a short list. */
export function fileOrEvents(raw: unknown, context: z.RefinementCtx): void {
  const value = raw as { media_id?: string; file_path?: string; expected_sha256?: string; events?: unknown[] }, issue = (message: string) => context.addIssue({ code: 'custom', message });
  if (Number(Boolean(value.media_id)) + Number(Boolean(value.file_path)) + Number(Boolean(value.events)) !== 1) issue('Pass one of media_id, file_path or events');
  if (fromFile(value) && !value.expected_sha256) issue('A file needs expected_sha256');
}

/** Fields of the tool. The platform adds where the events go. */
export function conversionInput<S extends z.ZodRawShape>(platform: ConversionPlatform, shape: S) {
  const name = text(50).transform(platform.names).describe(platform.namesHelp), keys = [...CONVERSION_KEYS, ...platform.hashed, ...Object.keys(platform.plain)];
  const customer = z.object({
    ...Object.fromEntries(platform.hashed.map(key => [key, key === 'phone' ? personField('phone', platform.phone).describe('With country code') : key === 'external_id' ? personField(key).describe('Your own customer ID') : personField(key)])),
    ...Object.fromEntries(Object.entries(platform.plain).map(([key, { value, about }]) => [key, about ? value.optional().describe(about) : value.optional()])),
  }).strict() as unknown as z.ZodType<Partial<Record<string, string>>>;
  return z.object({
    ...shape, ...fileFields,
    columns: z.partialRecord(z.enum(keys as [string, ...string[]]), text(200)).optional().describe('Header of a column with an unusual name'),
    defaults: z.object({ event_name: name.optional(), currency: currencyField.optional() }).strict().optional().describe('For a file, where a row has no value of its own'),
    phone_country_code: countryCodeField,
    events: z.array(z.object({ event_name: name, event_id: text(100).optional().describe('The same ID your pixel sends for this event, so it counts once'), customer, ...conversionFields, event_source_url: z.url({ protocol: /^https?$/ }).optional().describe('Page address, for website events') }).strict()).min(1).max(platform.batch).optional().describe('Only for a few events. Prefer a file'),
  }).superRefine(fileOrEvents);
}
export interface ConversionPayload {
  media_id?: string; file_path?: string; expected_sha256?: string; columns?: Record<string, string>; defaults?: { event_name?: string; currency?: string }; phone_country_code?: string;
  events?: Array<Omit<Conversion, 'name' | 'at' | 'day' | 'id' | 'url' | 'customer'> & { event_name: string; event_time: string; event_id?: string; event_source_url?: string; customer: Partial<Record<string, string>> }>;
}
export interface CollectedConversions { found: Conversion[]; skipped: Map<string, number>; unused: string[] }

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
/** Why an event cannot be sent, on any platform. The platform's own `problem` goes before the currency checks, because it can say more about them. */
function anyProblem(event: Conversion, now: number, problem: (event: Conversion) => string | undefined): string | undefined {
  if (event.at > now + 60_000) return 'in the future';
  const own = problem(event);
  if (own) return own;
  // Some platforms read an amount without a currency as US dollars.
  if (event.value !== undefined && !event.currency) return 'with a value but no currency';
  if (event.currency && !CURRENCIES.has(event.currency)) return `in a currency that does not exist (${event.currency})`;
  return undefined;
}

/** `problem` says why the platform would refuse an event. In a file such rows are left out and counted, in a short list they stop the request. */
export async function collectConversions(platform: ConversionPlatform, payload: ConversionPayload, { media, timeZone, now, problem }: { media: MediaResolver; timeZone: string; now: number; problem: (event: Conversion) => string | undefined }): Promise<CollectedConversions> {
  if (payload.events) return { skipped: new Map(), unused: [], found: payload.events.map(({ event_name, event_time, event_id, event_source_url, customer, ...rest }, index) => {
    const event: Conversion = { ...rest, name: event_name, at: Date.parse(event_time), id: event_id, url: event_source_url, customer: Object.fromEntries(Object.entries(customer).filter((entry): entry is [string, string] => entry[1] !== undefined)) }, wrong = anyProblem(event, now, problem);
    if (wrong) throw new AdportError('INVALID_INPUT', `Event ${index + 1} (${event.name}) is ${wrong}.`);
    return event;
  }) };
  const keys = [...platform.hashed, ...Object.keys(platform.plain)], { bytes } = await media.read(payload as MediaSource, { maxBytes: MAX_CONVERSION_FILE_BYTES, contentTypes: ['text/csv'] });
  const headers = { ...CONVERSION_HEADERS, ...Object.fromEntries(platform.hashed.map(key => [key, PERSON_HEADERS[key]])), ...Object.fromEntries(Object.entries(platform.plain).map(([key, value]) => [key, value.headers])) } as Record<string, readonly string[]>;
  const table = readTable<string>(bytes, headers, payload.columns);
  const usable = (key: string, value: string): string | undefined => {
    if (!value) return undefined;
    const plain = platform.plain[key];
    return plain ? plain.value.safeParse(value).data : hashed(key as HashedKey, value, payload.phone_country_code, key === 'phone' ? platform.phone : undefined);
  };
  const finish = (event: Omit<Conversion, 'customer'>, cell: (key: string) => string): Conversion | string => {
    const result = { ...event, customer: Object.fromEntries(keys.map(key => [key, usable(key, cell(key))]).filter((entry): entry is [string, string] => Boolean(entry[1]))) };
    return anyProblem(result, now, problem) ?? result;
  };
  return { ...readConversions<string, Conversion>(table, { timeZone, now, defaults: payload.defaults, name: platform.names, finish }), unused: table.unused };
}

/** What stays the same when the same event is read again. */
export const conversionIdentity = ({ name, at, day, id, value, currency, order_id, content_ids, url, customer }: Conversion): unknown => [name, day ?? at, id, value, currency, order_id, content_ids, url, Object.entries(customer).sort(([a], [b]) => a < b ? -1 : 1)];

/** The approval card and the line that binds the approval to exactly these events. */
export function conversionPreview(platform: ConversionPlatform, { account, sourceId, source, place = 'pixel', timeZone, collected: { found, skipped, unused }, fields = [], notices = [], settings = '' }: {
  account: string; sourceId: string; source: string; place?: string; timeZone: string; collected: CollectedConversions; fields?: ReviewField[]; notices?: string[]; settings?: string;
}): Omit<WritePreview, 'serverValidated'> {
  const { names, fields: summary } = conversionReview(found, timeZone), total = found.length, used = new Set(found.flatMap(event => Object.keys(event.customer))), plain = Object.entries(platform.plain).filter(([key]) => used.has(key)).map(([, { label }]) => label);
  const change = `+ ${total} events to ${sourceId}: ${[...names].map(([key, value]) => `${value} ${key}`).join(', ')}; prepared events ${contentHash(found.map(conversionIdentity))}${settings}`;
  const matched = [...platform.hashed.filter(key => used.has(key)).map(key => PERSON_LABELS[key]), ...plain].join(', ');
  return {
    summary: `Send ${total.toLocaleString('en')} conversion event${total === 1 ? '' : 's'} to ${platform.label} ${place} "${source}"`, coercions: [], budgetDeltas: [],
    changes: [change], fingerprint: change,
    review: { provider: platform.id, accountId: account, kind: 'create', title: 'Send conversions', subject: source, fields: [
      ...summary, { label: 'Matched by', after: matched.charAt(0).toUpperCase() + matched.slice(1) }, ...fields,
      ...(skipped.size ? [{ label: 'Left out', after: reasons(skipped) }] : []), ...(unused.length ? [{ label: 'Columns not used', after: unused.join(', ') }] : []),
    ], notices: [
      `${platform.label} uses these events for reports and to optimize your ads. They cannot be taken back.`,
      `Adport hashes the data before it goes to ${platform.label}${plain.length ? `, except: ${plain.join(', ')}` : ''}. You need the right to use it for ads.`,
      ...notices,
      ...(found.some(event => !event.id && event.url) ? ['Events without an event ID count twice if your pixel reported them too.'] : []),
    ] },
  };
}
