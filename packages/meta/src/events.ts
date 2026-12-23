import { createHash } from 'node:crypto';
import { AdportError, defineTool, guardedWriteTool, type AnyToolDefinition, type MediaResolver, type MediaSource, type ReviewField, type WriteOperation } from '@adport/core';
import { z } from 'zod';
import { normalizeAccountId, type MetaGraphClient } from './client.js';
import { PERSON_HEADERS, PERSON_KEYS, PERSON_LABELS, count, countryCodeField, fileFields, fromFile, hashed, personFields, readTable, reasons, type PersonKey } from './people.js';
import type { WritePlan } from './plan.js';
import type { MetaAdsProvider } from './provider.js';
import { accountTimeZone, fromLocalTime, showTime, time } from './schedule.js';

type Row = Record<string, unknown>;
const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
const object = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const list = (value: unknown): Row[] => (Array.isArray(value) ? value : Array.isArray(object(value).data) ? object(value).data as unknown[] : []).map(object);
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const number = (value: number) => value.toLocaleString('en');

/** Meta takes this many events in one request. */
const BATCH = 1000, MAX_FILE_EVENTS = 20_000, MAX_FILE_BYTES = 20 * 1024 * 1024, DAY_MS = 86_400_000;
/** App and messaging events need device and conversation data that a list of conversions does not have. */
const SOURCES = { website: 'Website', physical_store: 'Store', phone_call: 'Phone call', email: 'Email', chat: 'Chat', system_generated: 'Automatic, such as a renewal', other: 'Other' } as const;
type Source = keyof typeof SOURCES;
const source = z.enum(Object.keys(SOURCES) as [Source, ...Source[]]);
const currency = z.string().regex(/^[A-Za-z]{3}$/).transform(value => value.toUpperCase());
const STANDARD = new Map(['PageView', 'ViewContent', 'Search', 'AddToCart', 'AddToWishlist', 'InitiateCheckout', 'AddPaymentInfo', 'Purchase', 'Lead', 'CompleteRegistration', 'Contact', 'CustomizeProduct', 'Donate', 'FindLocation', 'Schedule', 'StartTrial', 'SubmitApplication', 'Subscribe'].map(name => [name.toLowerCase(), name]));
/** Meta takes "purchase" for a custom event that no ad set optimizes for. */
const standardName = (value: string): string => STANDARD.get(value.toLowerCase().replace(/[\s_-]/g, '')) ?? value;
const eventName = z.string().trim().min(1).max(50).transform(standardName).describe('Standard name such as Purchase, Lead or CompleteRegistration, or your own');

/** Sent as they are, because Meta cannot match them otherwise. */
const BROWSER = { ip_address: 'client_ip_address', user_agent: 'client_user_agent', fbc: 'fbc', fbp: 'fbp', lead_id: 'lead_id' } as const;
type BrowserKey = keyof typeof BROWSER;
const HASHED: Record<PersonKey, string> = { email: 'em', phone: 'ph', first_name: 'fn', last_name: 'ln', city: 'ct', state: 'st', zip: 'zp', country: 'country', external_id: 'external_id' };
const LABELS: Record<PersonKey | BrowserKey, string> = { ...PERSON_LABELS, ip_address: 'IP address', user_agent: 'browser', fbc: 'ad click', fbp: 'browser ID', lead_id: 'lead ID' };
const CLICK = /^fb\.\d\.\d{13}\.\S+$/, LEAD = /^\d{5,20}$/;
type Customer = Partial<Record<PersonKey | BrowserKey, string>>;

const customer = z.object({
  ...personFields, ip_address: z.union([z.ipv4(), z.ipv6()]).optional(), user_agent: z.string().min(1).max(1000).optional(),
  fbc: z.string().regex(CLICK).optional().describe('Value of the _fbc cookie'), fbp: z.string().regex(CLICK).optional().describe('Value of the _fbp cookie'), lead_id: z.string().regex(LEAD).optional().describe('ID of a lead from a Meta lead form'),
}).strict();
const event = z.object({
  event_name: eventName, event_time: time.describe('When it happened, with offset'), action_source: source.describe('Where it happened'),
  event_id: z.string().min(1).max(100).optional().describe('The same ID your pixel sends for this event, so Meta counts it once'),
  customer, value: z.number().nonnegative().optional().describe('In whole units of the currency, such as 49.90'), currency: currency.optional(), order_id: z.string().min(1).max(100).optional(),
  content_ids: z.array(z.string().min(1).max(100)).min(1).max(100).optional(), content_type: z.enum(['product', 'product_group']).optional(),
  event_source_url: z.url({ protocol: /^https?$/ }).optional().describe('Page address. Required for website events'),
}).strict();
const FILE_KEYS = ['event_name', 'event_time', 'action_source', 'event_id', 'value', 'currency', 'order_id', 'event_source_url', 'fbclid', ...PERSON_KEYS, 'ip_address', 'user_agent', 'fbc', 'fbp', 'lead_id'] as const;
type FileKey = typeof FILE_KEYS[number];
const HEADERS: Record<FileKey, readonly string[]> = {
  ...PERSON_HEADERS,
  event_name: ['eventname', 'event', 'conversion', 'conversionname', 'ereignis'], event_time: ['eventtime', 'eventdate', 'time', 'timestamp', 'date', 'datetime', 'conversiontime', 'orderdate', 'purchasedate', 'createdat', 'paidat', 'datum', 'zeitpunkt', 'bestelldatum', 'kaufdatum'],
  action_source: ['actionsource'], event_id: ['eventid'], value: ['value', 'amount', 'revenue', 'total', 'conversionvalue', 'ordertotal', 'betrag', 'umsatz', 'summe'], currency: ['currency', 'currencycode', 'waehrung', 'wahrung'],
  order_id: ['orderid', 'ordernumber', 'order', 'transactionid', 'bestellnummer', 'bestellid', 'rechnungsnummer'], event_source_url: ['eventsourceurl', 'url', 'pageurl', 'landingpage'],
  fbclid: ['fbclid'], fbc: ['fbc'], fbp: ['fbp'], lead_id: ['leadid', 'metaleadid', 'facebookleadid'], ip_address: ['ip', 'ipaddress', 'clientipaddress'], user_agent: ['useragent', 'clientuseragent'],
};

const input = z.object({
  pixel_id: z.string().regex(/^\d+$/).describe('Pixel or dataset, from meta_list_pixels'),
  ...fileFields,
  columns: z.partialRecord(z.enum(FILE_KEYS), z.string().min(1).max(200)).optional().describe('Header of a column with an unusual name'),
  defaults: z.object({ event_name: eventName.optional(), action_source: source.optional(), currency: currency.optional() }).strict().optional().describe('For a file, where a row has no value of its own'),
  phone_country_code: countryCodeField,
  events: z.array(event).min(1).max(BATCH).optional().describe('Only for a few events. Prefer a file'),
  limited_data_use: z.boolean().optional().describe('Limited Data Use for people in US states with privacy laws'),
  test_event_code: z.string().regex(/^[A-Za-z0-9_-]{1,50}$/).optional().describe('From Test events in Events Manager. Shows the events there. Meta still counts them'),
}).superRefine((value, context) => {
  const issue = (message: string) => context.addIssue({ code: 'custom', message });
  if (Number(Boolean(value.media_id)) + Number(Boolean(value.file_path)) + Number(Boolean(value.events)) !== 1) issue('Pass one of media_id, file_path or events');
  if (fromFile(value) && !value.expected_sha256) issue('A file needs expected_sha256');
});
type Input = z.infer<typeof input>;
/** `day` is set when only the day is known, so an ID made from it stays the same. */
interface Conversion { name: string; at: number; day?: string; source: Source; id?: string; customer: Customer; value?: number; currency?: string; order_id?: string; content_ids?: string[]; content_type?: string; url?: string }

const SYMBOLS: Record<string, RegExp> = { '€': /^EUR$/, '£': /^GBP$/, $: /D$/ };
/** Amounts as people write them. "1.234" can be 1234 or 1.234, so it is not guessed. Another currency next to the amount is not ignored. */
export function amount(raw: string, money: string | undefined): number | undefined {
  const value = raw.replace(/[^\d.,-]/g, ''), unit = raw.replace(/[\d.,\s'’-]/g, '').toUpperCase();
  if (unit && unit !== money && !SYMBOLS[unit]?.test(money ?? '')) return undefined;
  const decimal = /^\d+(?:[.,]\d{1,2})?$/.test(value) ? value.replace(',', '.') : /^\d{1,3}(?:,\d{3})+\.\d{1,2}$/.test(value) ? value.replaceAll(',', '') : /^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(value) ? value.replaceAll('.', '').replace(',', '.') : undefined;
  return decimal === undefined ? undefined : Number(decimal);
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
  if (offset) return { at: Date.parse(`${iso}T${seconds}${/^(?:Z|UTC)$/i.test(offset) ? 'Z' : offset.replace(/^([+-]\d\d):?(\d\d)$/, '$1:$2')}`) };
  if (seconds) return { at: fromLocalTime(`${iso}T${seconds}`, timeZone) };
  const noon = fromLocalTime(`${iso}T12:00:00`, timeZone);
  return { at: noon <= now ? noon : fromLocalTime(`${iso}T00:00:00`, timeZone), day: iso };
}

/** Meta refuses events that match too many people. These combinations come from its best practices. */
const TOO_BROAD: ReadonlyArray<ReadonlySet<string>> = [new Set(['city', 'state', 'zip', 'country', 'user_agent']), new Set(['first_name']), new Set(['last_name'])];
/** Meta refuses a whole request for one event like these, so they never leave Adport. */
function problem({ name, at, source: where, customer: person, value, currency: money, url }: Conversion, now: number): string | undefined {
  const days = where === 'physical_store' ? 62 : 7, keys = Object.keys(person);
  if (at > now + 60_000) return 'in the future';
  if (at < now - days * DAY_MS) return `older than ${days} days`;
  if (TOO_BROAD.some(broad => keys.every(key => broad.has(key)))) return 'without an email, phone or other data to match a person';
  if (name === 'Purchase' && (value === undefined || !money)) return 'without a clear value and currency, which purchases need';
  if (value !== undefined && !money) return 'with a value but no currency';
  if (where === 'website' && (!url || !person.user_agent)) return 'from a website without event_source_url and user_agent, which Meta requires';
  return undefined;
}

/**
 * Sends conversions from a server and reads how well Meta can use them. Requests follow the Conversions API reference and its
 * Dataset Quality API, checked on 2026-12-23. The quality endpoint was read live, for a pixel without website events. Sending has no
 * dry run at Meta, and events with a test code count like any other, so sending is covered by simulated answers only.
 */
export class MetaEventService {
  constructor(private readonly client: MetaGraphClient, private readonly media: MediaResolver) {}

  supports(tool: string): boolean { return tool === 'meta_send_conversion_events'; }

  private async pixel(act: string, id: string): Promise<Row> {
    const pixels = await this.client.getPaged<Row>(`act_${act}/adspixels`, { fields: 'id,name,is_consolidated_container', limit: '100' }, 500);
    return pixels.find(pixel => text(pixel.id) === id) ?? invalid('This pixel does not belong to the selected ad account. meta_list_pixels shows its pixels.');
  }

  async plan(op: WriteOperation): Promise<WritePlan> {
    const act = normalizeAccountId(op.accountId), payload = op.payload as unknown as Input, now = Date.now();
    const [pixel, timeZone] = await Promise.all([this.pixel(act, payload.pixel_id), accountTimeZone(this.client, act)]);
    const { found, skipped, unused } = payload.events ? { found: given(payload.events, now), skipped: new Map<string, number>(), unused: [] } : await this.file(payload, timeZone, now);
    if (!found.length) invalid(`No event in the file can be sent: ${reasons(skipped)}.`);
    const stores = found.filter(item => item.source === 'physical_store').length;
    if (stores && pixel.is_consolidated_container === false) invalid('This pixel cannot take store sales yet. Turn it into a dataset in Events Manager first.');
    const events = wire(found, payload.limited_data_use === true), name = text(pixel.name) || payload.pixel_id, total = found.length;
    const names = new Map<string, number>(), values = new Map<string, number>(), places = new Set<string>(), keys = new Set<string>();
    for (const item of found) { count(names, item.name); if (item.currency && item.value) count(values, item.currency, item.value); places.add(SOURCES[item.source]); for (const key of Object.keys(item.customer)) keys.add(key); }
    const plainKeys = (Object.keys(BROWSER) as BrowserKey[]).filter(key => keys.has(key)), times = found.map(item => item.at), first = times.reduce((a, b) => Math.min(a, b)), last = times.reduce((a, b) => Math.max(a, b));
    const shownTime = (at: number) => showTime(new Date(at).toISOString(), timeZone);
    const fields: ReviewField[] = [
      { label: 'Events', after: [...names].map(([key, value]) => `${number(value)} ${key}`).join(', ') },
      ...(values.size ? [{ label: 'Total value', after: [...values].map(([key, value]) => `${value.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${key}`).join(', ') }] : []),
      { label: 'Happened', after: `${first === last ? shownTime(first) : `${shownTime(first)} to ${shownTime(last)}`} (${timeZone})` },
      { label: 'Where', after: [...places].join(', ') },
      { label: 'Matched by', after: sentence((Object.keys(LABELS) as Array<keyof typeof LABELS>).filter(key => keys.has(key)).map(key => LABELS[key])) },
      ...(skipped.size ? [{ label: 'Left out', after: reasons(skipped) }] : []),
      ...(unused.length ? [{ label: 'Columns not used', after: unused.join(', ') }] : []),
      ...(payload.limited_data_use ? [{ label: 'Limited Data Use', after: 'On' }] : []),
      ...(payload.test_event_code ? [{ label: 'Test code', after: payload.test_event_code }] : []),
    ];
    let details: Row = {}, warnings: string[] = [];
    return {
      summary: `Send ${number(total)} conversion event${total === 1 ? '' : 's'} to Meta pixel "${name}"`, coercions: [], budgetDeltas: [], serverValidated: false,
      changes: [`+ ${total} events to pixel ${payload.pixel_id}: ${[...names].map(([key, value]) => `${value} ${key}`).join(', ')}; prepared events ${sha256(found.map(item => ({ ...item, ...identity(item) })))}${payload.limited_data_use ? '; Limited Data Use' : ''}${payload.test_event_code ? `; test code ${payload.test_event_code}` : ''}`],
      review: { provider: 'meta', accountId: act, kind: 'create', title: 'Send conversions', subject: name, fields, notices: [
        'Meta uses these events for reports and to optimize your ads. They cannot be taken back.',
        `Adport hashes ${plainKeys.length ? `the data before it goes to Meta, except: ${plainKeys.map(key => LABELS[key]).join(', ')}` : 'the data before it goes to Meta'}. You need the right to use it for ads.`,
        ...(payload.test_event_code ? ['Meta counts events with a test code like all others.'] : []),
      ] },
      notes: ['Meta cannot check events in advance. It decides when you approve.'],
      execute: async () => { ({ details, warnings } = await this.send(payload.pixel_id, events, payload.test_event_code)); return [payload.pixel_id]; },
      resultDetails: () => details, resultWarnings: () => warnings,
    };
  }

  private async file(payload: Input, timeZone: string, now: number): Promise<{ found: Conversion[]; skipped: Map<string, number>; unused: string[] }> {
    const { bytes } = await this.media.read(payload as MediaSource, { maxBytes: MAX_FILE_BYTES, contentTypes: ['text/csv'] }), { rows, columns, unused } = readTable<FileKey>(bytes, HEADERS, payload.columns), { defaults = {} } = payload;
    if (rows.length > MAX_FILE_EVENTS) invalid(`A file can have up to ${number(MAX_FILE_EVENTS)} events. Split it.`);
    if (!columns.has('event_time')) invalid(`The file needs a column with the time of each event. It has: ${[...unused, ...[...columns.keys()]].join(', ')}. Name it with columns, such as {"event_time": "Paid on"}.`);
    if (!columns.has('event_name') && !defaults.event_name) invalid('Say what happened: add a column event_name, or pass it in defaults, such as Purchase.');
    if (!columns.has('action_source') && !defaults.action_source) invalid('Say where it happened: add a column action_source, or pass it in defaults, such as physical_store or phone_call.');
    const found: Conversion[] = [], skipped = new Map<string, number>();
    for (const cells of rows) {
      const cell = (key: FileKey) => { const index = columns.get(key); return index === undefined ? '' : cells[index]!.trim(); };
      const when = moment(cell('event_time'), timeZone, now), where = source.safeParse(cell('action_source').toLowerCase() || defaults.action_source), name = cell('event_name') ? standardName(cell('event_name')) : defaults.event_name;
      if (!when) { count(skipped, 'without a clear time, such as 2026-12-20 14:30'); continue; }
      if (!where.success) { count(skipped, 'with an unknown action_source'); continue; }
      if (!name || name.length > 50) { count(skipped, 'without a usable event name'); continue; }
      const person: Customer = {}, money = currency.safeParse(cell('currency') || defaults.currency), value = cell('value') ? amount(cell('value'), money.data) : undefined;
      for (const key of PERSON_KEYS) { const result = cell(key) && hashed(key, cell(key), payload.phone_country_code); if (result) person[key] = result; }
      if (z.union([z.ipv4(), z.ipv6()]).safeParse(cell('ip_address')).success) person.ip_address = cell('ip_address');
      if (cell('user_agent')) person.user_agent = cell('user_agent');
      if (CLICK.test(cell('fbc'))) person.fbc = cell('fbc'); else if (cell('fbclid')) person.fbc = `fb.1.${when.at}.${cell('fbclid')}`;
      if (CLICK.test(cell('fbp'))) person.fbp = cell('fbp');
      if (LEAD.test(cell('lead_id'))) person.lead_id = cell('lead_id');
      const url = z.url({ protocol: /^https?$/ }).safeParse(cell('event_source_url'));
      const item: Conversion = { name, ...when, source: where.data, customer: person, ...(cell('event_id') ? { id: cell('event_id') } : {}), ...(value === undefined ? {} : { value }), ...(money.success ? { currency: money.data } : {}), ...(cell('order_id') ? { order_id: cell('order_id') } : {}), ...(url.success ? { url: url.data } : {}) };
      const wrong = cell('value') && value === undefined ? 'with a value that is not clear, such as 1.234' : problem(item, now);
      if (wrong) count(skipped, wrong); else found.push(item);
    }
    return { found, skipped, unused };
  }

  private async send(pixelId: string, events: Row[], testCode: string | undefined): Promise<{ details: Row; warnings: string[] }> {
    let received = 0;
    const warnings = new Set<string>();
    for (let start = 0; start < events.length; start += BATCH) {
      // Meta defines lead IDs as numbers, and they can be too long for JavaScript.
      const data = JSON.stringify(events.slice(start, start + BATCH)).replace(/"lead_id":"(\d+)"/g, '"lead_id":$1');
      try {
        const result = await this.client.post<Row>(`${pixelId}/events`, { data, ...(testCode ? { test_event_code: testCode } : {}) });
        if (typeof result.events_received !== 'number') throw new AdportError('PROVIDER_ERROR', 'Meta did not confirm that it received the events.');
        received += result.events_received;
        for (const message of Array.isArray(result.messages) ? result.messages.map(text).filter(Boolean).slice(0, 10) : []) warnings.add(message);
      } catch (error) {
        throw new AdportError('PROVIDER_ERROR', `Meta received ${number(received)} of ${number(events.length)} events, then stopped: ${error instanceof AdportError ? error.message : 'The connection to Meta was interrupted.'}\n  Correct the problem and send the same events again within 48 hours. Each one has an ID, so Meta keeps only the first copy.`, { resourceIds: [pixelId], events_received: received });
      }
    }
    return { details: { pixel_id: pixelId, events_sent: events.length, events_received: received }, warnings: [...warnings] };
  }

  async quality({ account_id, pixel_id }: { account_id: string; pixel_id: string }): Promise<z.infer<typeof qualityOutput>> {
    const act = normalizeAccountId(account_id), pixel = await this.pixel(act, pixel_id), missing: string[] = [];
    // Meta added the second group later. An API version that does not know a field refuses the whole request.
    const read = (fields: string) => this.client.get<Row>('dataset_quality', { dataset_id: pixel_id, fields: `web{event_name,${fields}}` }).then(result => list(result.web));
    const optional = (label: string, fields: string) => read(fields).catch((error: unknown) => { if (object(object((error as AdportError).details).error).code !== 100) throw error; missing.push(label); return []; });
    const groups = await Promise.all([
      read('event_match_quality{composite_score,match_key_feedback{identifier,coverage{percentage}},diagnostics{name,solution,percentage}},event_coverage{percentage,goal_percentage},data_freshness{upload_frequency},event_potential_aly_acr_increase{percentage}'),
      optional('ad spend', 'event_spend{amount,currency_code},event_ad_sets{ad_set_id,ad_set_name,event_use}'), optional('value problems', 'value_diagnostics{issue_type,issue_rate}'), optional('delay', 'event_delay{pct_delayed_over_2h,pct_delayed_over_24h}'),
    ]);
    const events = new Map<string, Row>();
    for (const row of groups.flat()) { const name = text(row.event_name); if (name) events.set(name, { ...events.get(name), ...row }); }
    const spend = (row: Row) => Number(object(row.event_spend).amount) || 0;
    return {
      pixel_id, pixel_name: text(pixel.name) || pixel_id, events: [...events.values()].sort((a, b) => spend(b) - spend(a)).map(measured),
      ...(missing.length ? { not_available: missing } : {}), ...(events.size ? {} : { note: 'Meta has no recent website events for this pixel, so there is nothing to rate. It does not rate app, store or CRM events here.' }),
    };
  }
}

const sentence = (words: string[]): string => { const all = words.join(', '); return all.charAt(0).toUpperCase() + all.slice(1); };

function given(events: NonNullable<Input['events']>, now: number): Conversion[] {
  return events.map((item, index) => {
    const result: Conversion = { name: item.event_name, at: Date.parse(item.event_time), source: item.action_source, id: item.event_id, customer: Object.fromEntries(Object.entries(item.customer).filter(([, value]) => value !== undefined)), value: item.value, currency: item.currency, order_id: item.order_id, content_ids: item.content_ids, content_type: item.content_type, url: item.event_source_url };
    const wrong = problem(result, now);
    if (wrong) invalid(`Event ${index + 1} (${item.event_name}) is ${wrong}.`);
    return result;
  });
}

const sha256 = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** What stays the same when the same event is read again. A click ID carries the time, which moves when only the day is known. */
const identity = ({ at, day, customer: person }: Conversion) => ({ at: day ?? at, customer: Object.entries(person).map(([key, value]) => [key, key === 'fbc' ? value.replace(/^fb\.\d\.\d+\./, '') : value]).sort(([a], [b]) => a! < b! ? -1 : 1) });
/** Events without an ID get one from their content, so the same list sent twice is recognized. Equal rows are numbered. */
function wire(events: Conversion[], limited: boolean): Row[] {
  const seen = new Map<string, number>();
  return events.map(item => {
    const { customer: person } = item;
    let eventId = item.id;
    if (!eventId) {
      const base = sha256([item.name, item.source, item.order_id, item.value, item.currency, identity(item)]).slice(0, 32);
      count(seen, base); eventId = `adport-${base}${seen.get(base)! > 1 ? `-${seen.get(base)}` : ''}`;
    }
    const custom = { value: item.value, currency: item.currency, order_id: item.order_id, content_ids: item.content_ids, content_type: item.content_type };
    return {
      event_name: item.name, event_time: Math.floor(item.at / 1000), event_id: eventId, action_source: item.source, ...(item.url ? { event_source_url: item.url } : {}),
      user_data: Object.fromEntries(Object.entries(person).map(([key, value]) => key in HASHED ? [HASHED[key as PersonKey], [value]] : [BROWSER[key as BrowserKey], value])),
      ...(Object.values(custom).some(value => value !== undefined) ? { custom_data: custom } : {}),
      // Zero asks Meta to find out where the person is.
      ...(limited ? { data_processing_options: ['LDU'], data_processing_options_country: 0, data_processing_options_state: 0 } : {}),
    };
  });
}

const percent = z.number();
const measuredEvent = z.object({
  event: z.string(), match_quality: z.number().optional().describe('0 to 10. How well Meta can match the events with people'), sent_with: z.array(z.object({ key: z.string(), percent })).optional(),
  problems: z.array(z.object({ problem: z.string(), advice: z.string().optional(), percent: percent.optional() })).optional(),
  server_coverage_percent: percent.optional().describe('Pixel events that also arrive from the server'), server_coverage_goal_percent: percent.optional(), arrives: z.string().optional(), late_over_2h_percent: percent.optional(), late_over_24h_percent: percent.optional(),
  possible_gain_percent: percent.optional().describe('More reported conversions that similar advertisers saw with server events'), ad_spend: z.number().optional(), currency: z.string().optional(), used_by: z.array(z.object({ ad_set_id: z.string(), name: z.string().optional(), use: z.string().optional() })).optional(),
});
const qualityOutput = z.object({ pixel_id: z.string(), pixel_name: z.string(), events: z.array(measuredEvent), not_available: z.array(z.string()).optional(), note: z.string().optional() });

function measured(row: Row): z.infer<typeof measuredEvent> {
  const match = object(row.event_match_quality), coverage = object(row.event_coverage), delay = object(row.event_delay), spend = object(row.event_spend), numeric = (key: string, value: unknown) => typeof value === 'number' ? { [key]: value } : {};
  const sent = list(match.match_key_feedback).filter(item => item.identifier).map(item => ({ key: text(item.identifier), percent: Number(object(item.coverage).percentage) || 0 })).sort((a, b) => b.percent - a.percent);
  const problems = [
    ...list(match.diagnostics).filter(item => item.name).map(item => ({ problem: text(item.name), ...(item.solution ? { advice: text(item.solution) } : {}), ...numeric('percent', item.percentage) })),
    ...list(row.value_diagnostics).filter(item => item.issue_type).map(item => ({ problem: text(item.issue_type).toLowerCase().replaceAll('_', ' ').replace(/^./, first => first.toUpperCase()), ...(typeof item.issue_rate === 'number' ? { percent: Math.round(item.issue_rate * 1000) / 10 } : {}) })),
  ];
  const usedBy = list(row.event_ad_sets).filter(item => item.ad_set_id).map(item => ({ ad_set_id: text(item.ad_set_id), ...(item.ad_set_name ? { name: text(item.ad_set_name) } : {}), ...(item.event_use ? { use: text(item.event_use).toLowerCase() } : {}) }));
  return {
    event: text(row.event_name), ...numeric('match_quality', match.composite_score), ...(sent.length ? { sent_with: sent } : {}), ...(problems.length ? { problems } : {}),
    ...numeric('server_coverage_percent', coverage.percentage), ...numeric('server_coverage_goal_percent', coverage.goal_percentage), ...(object(row.data_freshness).upload_frequency ? { arrives: text(object(row.data_freshness).upload_frequency).replaceAll('_', ' ') } : {}),
    ...numeric('late_over_2h_percent', delay.pct_delayed_over_2h), ...numeric('late_over_24h_percent', delay.pct_delayed_over_24h), ...numeric('possible_gain_percent', object(row.event_potential_aly_acr_increase).percentage),
    ...numeric('ad_spend', spend.amount), ...(spend.currency_code ? { currency: text(spend.currency_code) } : {}), ...(usedBy.length ? { used_by: usedBy } : {}),
  };
}

export function metaEventTools(provider: MetaAdsProvider): AnyToolDefinition[] {
  const catalog = { category: 'measurement', exposure: 'standard' } as const;
  return [
    guardedWriteTool({ name: 'meta_send_conversion_events', namespace: 'meta', provider: 'meta', kind: 'create', destructive: true, catalog, sensitiveInputs: ['events'], payload: input,
      description: 'Send conversions such as store sales, phone orders or qualified leads to a Meta pixel (Conversions API), from a CSV or a few events. Pass the file itself: Adport reads and hashes it, so do not open it or copy its contents. Meta takes events up to 7 days old, store sales up to 62.' }),
    defineTool({ name: 'meta_event_quality', namespace: 'meta', catalog, annotations: { readOnly: true }, input: z.object({ account_id: z.string().regex(/^(act_)?\d+$/), pixel_id: z.string().regex(/^\d+$/) }), output: qualityOutput,
      description: 'Rate the website events of a Meta pixel: match quality, which customer data arrives, missing server events, wrong values, delays and the ad sets that depend on them. Events with the most ad spend come first.', handler: query => provider.events.quality(query) }),
  ];
}
