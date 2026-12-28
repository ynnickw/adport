import { AdportError, CONVERSION_HEADERS, CONVERSION_KEYS, MAX_CONVERSION_FILE_BYTES, PERSON_HEADERS, PERSON_LABELS, contentHash, conversionFields, conversionIds, conversionReview, countryCodeField, currencyField, defineTool, fileFields, fromFile, guardedWriteTool, hashed, knownTimeZone, personField, readConversions, readTable, reasons, sendConversions, showTime, standardNames, type AnyToolDefinition, type Conversion, type MediaResolver, type MediaSource, type ReviewField, type WriteOperation, type WritePreview, type WriteResult } from '@adport/core';
import { z } from 'zod';
import type { TikTokClient } from './client.js';
import type { TikTokMeasurementService } from './measurement.js';
import type { TikTokAdsProvider } from './provider.js';

type Plan = Omit<WritePreview, 'serverValidated'> & { execute(): Promise<WriteResult> };
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const number = (value: number) => value.toLocaleString('en');
const accountId = z.string().regex(/^\d+$/), text = z.string(), id = z.union([z.string().min(1), z.number().int().positive().safe()]).transform(String);

/** TikTok refuses requests with more events than this. */
const BATCH = 1000, DAY_MS = 86_400_000;
/** App events are left out: TikTok takes them only from advertisers it has chosen. */
const SOURCES = { web: 'Website', offline: 'Store or phone', crm: 'Leads in your CRM' } as const;
type Source = keyof typeof SOURCES;
const EVENTS = ['AddPaymentInfo', 'AddToCart', 'AddToWishlist', 'ApplicationApproval', 'CompleteRegistration', 'Contact', 'CustomizeProduct', 'Download', 'FindLocation', 'InitiateCheckout', 'Lead', 'Purchase', 'Schedule', 'Search', 'StartTrial', 'SubmitApplication', 'Subscribe', 'ViewContent'];
const standardName = standardNames(EVENTS), eventName = z.string().trim().min(1).max(50).transform(standardName).describe('Standard name such as Purchase, Lead or CompleteRegistration. Your own names work for web and crm');
const CURRENCIES = new Set('AED ARS AUD BDT BHD BIF BOB BRL CAD CHF CLP CNY COP CRC CZK DKK DZD EGP EUR GBP GTQ HKD HNL HUF IDR ILS INR ISK JPY KES KHR KRW KWD KZT MAD MOP MXN MYR NGN NIO NOK NZD OMR PEN PHP PKR PLN PYG QAR RON RUB SAR SEK SGD THB TRY TWD UAH USD VES VND ZAR'.split(' '));

const HASHED = ['email', 'phone', 'external_id'] as const, PLAIN = ['ip_address', 'user_agent', 'ttclid', 'ttp', 'lead_id'] as const;
type HashedKey = typeof HASHED[number];
type Key = HashedKey | typeof PLAIN[number];
const LABELS: Record<Key, string> = { email: PERSON_LABELS.email, phone: PERSON_LABELS.phone, external_id: PERSON_LABELS.external_id, ip_address: 'IP address', user_agent: 'browser', ttclid: 'ad click', ttp: 'browser ID', lead_id: 'lead ID' };
/** What TikTok reads from each source. */
const KEYS: Record<Source, readonly Key[]> = { web: ['email', 'phone', 'external_id', 'ip_address', 'user_agent', 'ttclid', 'ttp'], offline: ['email', 'phone'], crm: ['lead_id', 'email', 'phone', 'external_id'] };
const HEADERS: Record<Key, readonly string[]> = {
  email: PERSON_HEADERS.email, phone: PERSON_HEADERS.phone, external_id: PERSON_HEADERS.external_id,
  ip_address: ['ip', 'ipaddress', 'clientipaddress'], user_agent: ['useragent', 'clientuseragent'], ttclid: ['ttclid'], ttp: ['ttp'], lead_id: ['leadid', 'tiktokleadid'],
};
const withPlus = (value: string) => `+${value}`, LEAD = /^[\w-]{5,100}$/, address = z.union([z.ipv4(), z.ipv6()]);

const event = z.object({
  event_name: eventName, event_id: z.string().min(1).max(100).optional().describe('The same ID your pixel sends for this event, so TikTok counts it once'),
  customer: z.object({
    email: personField('email'), phone: personField('phone', withPlus).describe('With country code'), external_id: personField('external_id').describe('Your own customer ID'),
    ip_address: address.optional(), user_agent: z.string().min(1).max(1000).optional(), ttclid: z.string().min(1).max(1000).optional().describe('Click ID from the page address'), ttp: z.string().min(1).max(200).optional().describe('Value of the _ttp cookie'),
    lead_id: z.string().regex(LEAD).optional().describe('ID of the lead at TikTok. Required for crm'),
  }).strict(), ...conversionFields,
  event_source_url: z.url({ protocol: /^https?$/ }).optional().describe('Page address. Required for web'),
}).strict();
const FILE_KEYS = [...CONVERSION_KEYS, ...HASHED, ...PLAIN] as const;
type FileKey = typeof FILE_KEYS[number];

const input = z.object({
  event_source: z.enum(['web', 'offline', 'crm']).describe('web: website events of a pixel. offline: sales in a store or by phone. crm: what became of leads from TikTok lead forms'),
  event_source_id: z.string().regex(/^\d+$/).describe('Pixel ID from tiktok_pixels, or event set ID from tiktok_event_sets'),
  ...fileFields,
  columns: z.partialRecord(z.enum(FILE_KEYS), z.string().min(1).max(200)).optional().describe('Header of a column with an unusual name'),
  defaults: z.object({ event_name: eventName.optional(), currency: currencyField.optional() }).strict().optional().describe('For a file, where a row has no value of its own'),
  phone_country_code: countryCodeField,
  events: z.array(event).min(1).max(BATCH).optional().describe('Only for a few events. Prefer a file'),
  limited_data_use: z.boolean().optional().describe('Limited Data Use for people in US states with privacy laws. Only for web'),
  test_event_code: z.string().regex(/^[A-Za-z0-9_-]{1,50}$/).optional().describe('From Test Events in TikTok Events Manager. Shows the events there'),
}).superRefine((value, context) => {
  const issue = (message: string) => context.addIssue({ code: 'custom', message });
  if (Number(Boolean(value.media_id)) + Number(Boolean(value.file_path)) + Number(Boolean(value.events)) !== 1) issue('Pass one of media_id, file_path or events');
  if (fromFile(value) && !value.expected_sha256) issue('A file needs expected_sha256');
  if (value.limited_data_use && value.event_source !== 'web') issue('Limited Data Use is only for web');
});
type Input = z.infer<typeof input>;
const newSet = z.object({
  event_source: z.enum(['offline', 'crm']).describe('offline: sales in a store or by phone. crm: leads from TikTok lead forms'), name: z.string().trim().min(1).max(40),
  description: z.string().trim().min(1).max(200).optional().describe('Only for offline'),
  auto_tracking: z.boolean().optional().describe('Only for offline. New campaigns track this event set. On unless you say otherwise'),
}).strict().superRefine((value, context) => { if (value.event_source === 'crm' && (value.description !== undefined || value.auto_tracking !== undefined)) context.addIssue({ code: 'custom', message: 'description and auto_tracking are only for offline' }); });

const eventSet = z.object({ event_set_id: z.string(), name: z.string(), event_source: z.enum(['offline', 'crm']), description: z.string().optional(), auto_tracking: z.boolean().optional().describe('New campaigns track this event set'), created_at: z.string().optional() });
const setsOutput = z.object({ event_sets: z.array(eventSet), not_available: z.array(z.object({ event_source: z.string(), reason: z.string() })).optional(), note: z.string().optional() });
type EventSet = z.infer<typeof eventSet>;
const nativeSet = z.looseObject({ event_set_id: id, name: text, advertiser_id: id.optional(), description: text.nullish(), auto_tracking: z.boolean().nullish(), create_time: text.nullish() });

/** TikTok refuses a whole request for one event like these, or takes it and never uses it. So they do not leave Adport. */
function problem(source: Source, limited: boolean, now: number, { name, at, value, currency, url, customer }: Conversion): string | undefined {
  if (at > now + 60_000) return 'in the future';
  if (source === 'offline' && at < now - 28 * DAY_MS) return 'older than 28 days, which TikTok does not count';
  if (source === 'offline' && !EVENTS.includes(name)) return 'with an event name TikTok does not know. Store sales need a standard name, such as Purchase';
  if (source === 'crm' && !customer.lead_id) return 'without the lead ID from TikTok';
  if (source !== 'crm' && !(customer.email || customer.phone || customer.external_id || customer.ttclid || customer.ttp || (customer.ip_address && customer.user_agent))) return source === 'web' ? 'without an email, phone, click ID or other data to match a person' : 'without a usable email or phone number';
  if (source === 'web' && !url) return 'without event_source_url, which TikTok needs for websites';
  if (limited && !customer.ip_address) return 'without an IP address, which Limited Data Use needs';
  if (value !== undefined && !currency) return 'with a value but no currency';
  if (currency && !CURRENCIES.has(currency)) return `in a currency TikTok does not take (${currency})`;
  return undefined;
}

/**
 * Sends conversions and manages the event sets they go to. Requests, limits and answers follow TikTok's Events API 2.0 reference and its
 * setup guides for web, offline and CRM, read on 2026-12-23. TikTok has no dry run, so sending is covered by simulated answers only.
 */
export class TikTokEventService {
  constructor(private readonly client: TikTokClient, private readonly measurement: TikTokMeasurementService, private readonly media: MediaResolver) {}

  private async setsOf(account: string, source: 'offline' | 'crm', setId?: string): Promise<EventSet[]> {
    const data = await this.client.get<Record<string, unknown>>(source === 'offline' ? 'offline/get' : 'crm/list', { advertiser_id: account, ...(setId ? { event_set_ids: [setId] } : {}) });
    const sets = z.array(nativeSet).safeParse(data[source === 'offline' ? 'event_set_list' : 'crm_event_sets'] ?? []);
    if (!sets.success || sets.data.some(row => row.advertiser_id !== undefined && row.advertiser_id !== account)) throw new AdportError('PROVIDER_ERROR', 'TikTok answered with event sets that Adport cannot read.');
    return sets.data.map(row => ({ event_set_id: row.event_set_id, name: row.name, event_source: source, ...(row.description ? { description: row.description } : {}), ...(typeof row.auto_tracking === 'boolean' ? { auto_tracking: row.auto_tracking } : {}), ...(row.create_time ? { created_at: row.create_time } : {}) }));
  }

  async sets(account: string): Promise<z.infer<typeof setsOutput>> {
    const kinds = ['offline', 'crm'] as const, results = await Promise.allSettled(kinds.map(kind => this.setsOf(account, kind)));
    if (results.every(result => result.status === 'rejected')) throw results[0]!.reason;
    const event_sets = results.flatMap(result => result.status === 'fulfilled' ? result.value : []), failed = results.flatMap((result, index) => result.status === 'rejected' ? [{ event_source: kinds[index]!, reason: result.reason instanceof AdportError ? result.reason.message : 'TikTok did not answer.' }] : []);
    return { event_sets, ...(failed.length ? { not_available: failed } : {}), ...(event_sets.length || failed.length ? {} : { note: 'This account has no event sets yet. tiktok_create_event_set makes one.' }) };
  }

  /** The name to show, and the ID that TikTok wants in the request. For websites that is the code of the pixel. */
  private async source(account: string, source: Source, sourceId: string): Promise<{ name: string; nativeId: string }> {
    if (source === 'web') {
      const { pixel } = await this.measurement.get(account, sourceId), code = pixel.pixel_code;
      if (typeof code !== 'string' || !code) throw new AdportError('PROVIDER_ERROR', 'TikTok did not return the code of this pixel, which events need.');
      return { name: pixel.pixel_name, nativeId: code };
    }
    const set = (await this.setsOf(account, source, sourceId)).find(row => row.event_set_id === sourceId);
    return set ? { name: set.name, nativeId: set.event_set_id } : invalid(`This account has no ${source === 'crm' ? 'CRM' : 'offline'} event set with this ID. tiktok_event_sets shows them.`);
  }

  private async timeZone(account: string): Promise<string> {
    const { list } = await this.client.get<{ list?: Array<{ timezone?: string; display_timezone?: string }> }>('advertiser/info', { advertiser_ids: [account], fields: ['timezone', 'display_timezone'] });
    return knownTimeZone(list?.[0]?.display_timezone || list?.[0]?.timezone);
  }

  async plan(op: WriteOperation): Promise<Plan> {
    return op.tool === 'tiktok_create_event_set' ? this.create(op.accountId, op.payload as z.infer<typeof newSet>) : this.events(op.accountId, op.payload as unknown as Input);
  }

  private create(account: string, { event_source, name, description, auto_tracking = true }: z.infer<typeof newSet>): Plan {
    const offline = event_source === 'offline';
    return {
      summary: `Create TikTok event set "${name}"`, changes: [`+ ${event_source} event set ${JSON.stringify(name)}${offline ? `; new campaigns track it: ${auto_tracking ? 'yes' : 'no'}` : ''}`], coercions: [], budgetDeltas: [],
      review: { provider: 'tiktok', accountId: account, kind: 'create', title: 'Create event set', subject: name, fields: [
        { label: 'For', after: SOURCES[event_source] }, ...(description ? [{ label: 'Description', after: description }] : []), ...(offline ? [{ label: 'New campaigns', after: auto_tracking ? 'Track this event set' : 'Do not track it' }] : []),
      ], notices: offline ? ['TikTok counts store sales only for ads that track the event set. For ads you already have, choose it in TikTok Ads Manager.'] : [] },
      execute: async () => {
        const created = z.object({ event_set_id: id }).safeParse(await this.client.post(offline ? 'offline/create' : 'crm/create', { advertiser_id: account, name, ...(description ? { description } : {}), ...(offline ? { auto_tracking } : {}) }));
        if (!created.success) throw new AdportError('PROVIDER_ERROR', 'TikTok did not return the ID of the new event set. Look at tiktok_event_sets before you try again.');
        return { applied: true, resourceIds: [created.data.event_set_id], details: { event_set_id: created.data.event_set_id, event_source } };
      },
    };
  }

  private async events(account: string, payload: Input): Promise<Plan> {
    const now = Date.now(), { event_source: source, event_source_id: sourceId, limited_data_use: limited = false, test_event_code: testCode } = payload;
    const [{ name, nativeId }, timeZone] = await Promise.all([this.source(account, source, sourceId), this.timeZone(account)]);
    const { found, skipped, unused } = payload.events ? { found: given(payload.events, source, limited, now), skipped: new Map<string, number>(), unused: [] } : await this.file(payload, timeZone, now);
    const { names, fields: summary } = conversionReview(found, timeZone), total = found.length, used = new Set(found.flatMap(item => Object.keys(item.customer))), keys = KEYS[source].filter(key => used.has(key)), plain = keys.filter(key => !(HASHED as readonly string[]).includes(key)), matched = keys.map(key => LABELS[key]).join(', ');
    const late = source === 'offline' ? 0 : found.filter(item => item.at < now - 7 * DAY_MS).length, worthless = found.filter(item => item.name === 'Purchase' && item.value === undefined).length;
    const ids = conversionIds(found, identity), events = found.map((item, index) => wire(item, ids[index]!, source, limited));
    const fields: ReviewField[] = [
      ...summary, { label: 'Where', after: SOURCES[source] }, { label: 'Matched by', after: matched.charAt(0).toUpperCase() + matched.slice(1) },
      ...(skipped.size ? [{ label: 'Left out', after: reasons(skipped) }] : []), ...(unused.length ? [{ label: 'Columns not used', after: unused.join(', ') }] : []),
      ...(limited ? [{ label: 'Limited Data Use', after: 'On' }] : []), ...(testCode ? [{ label: 'Test code', after: testCode }] : []),
    ];
    const change = `+ ${total} ${source} events to ${sourceId}: ${[...names].map(([key, value]) => `${value} ${key}`).join(', ')}; prepared events ${contentHash(found.map(identity))}${limited ? '; Limited Data Use' : ''}${testCode ? `; test code ${testCode}` : ''}`;
    return {
      summary: `Send ${number(total)} conversion event${total === 1 ? '' : 's'} to TikTok ${source === 'web' ? 'pixel' : 'event set'} "${name}"`, coercions: [], budgetDeltas: [],
      changes: [change], fingerprint: change,
      review: { provider: 'tiktok', accountId: account, kind: 'create', title: 'Send conversions', subject: name, fields, notices: [
        'TikTok uses these events for reports and to optimize your ads. They cannot be taken back.',
        `Adport hashes the data before it goes to TikTok${plain.length ? `, except: ${plain.map(key => LABELS[key]).join(', ')}` : ''}. You need the right to use it for ads.`,
        ...(source === 'offline' ? ['TikTok counts store sales only for ads that track this event set.'] : []),
        ...(late ? [`${number(late)} of these events ${late === 1 ? 'is' : 'are'} older than 7 days. TikTok counts ${late === 1 ? 'it' : 'them'} only if your attribution window is long enough.`] : []),
        ...(worthless ? [`${number(worthless)} purchase${worthless === 1 ? ' has' : 's have'} no value, so ${worthless === 1 ? 'it is' : 'they are'} missing in the return on ad spend.`] : []),
        ...(source === 'web' && found.some(item => !item.id) ? ['Events without an event ID count twice if your pixel reported them too.'] : []),
      ] },
      notes: ['TikTok cannot check events in advance. It decides when you approve.'],
      execute: async () => {
        const received = await sendConversions('TikTok', sourceId, events, BATCH, async (part, start) => {
          try { await this.client.post('event/track', { event_source: source, event_source_id: nativeId, ...(testCode ? { test_event_code: testCode } : {}), data: part }); } catch (error) {
            // TikTok names the event by its place in the request, which says nothing to the person who sent a file.
            const place = error instanceof AdportError ? /\bdata\.(\d+)\b/.exec(error.message)?.[1] : undefined, item = place === undefined ? undefined : found[start + Number(place)];
            throw item ? new AdportError('PROVIDER_ERROR', `${(error as AdportError).message}\n  It is about the ${item.name} of ${showTime(item.at, timeZone)}${item.order_id ? `, order ${item.order_id}` : ''}.`) : error;
          }
          return part.length;
        });
        return { applied: true, resourceIds: [sourceId], details: { event_source: source, event_source_id: sourceId, events_sent: total, events_received: received } };
      },
    };
  }

  private async file(payload: Input, timeZone: string, now: number): Promise<{ found: Conversion[]; skipped: Map<string, number>; unused: string[] }> {
    const { event_source: source, limited_data_use: limited = false, phone_country_code: countryCode } = payload, allowed = KEYS[source], unknown = Object.keys(payload.columns ?? {}).find(key => key in HEADERS && !allowed.includes(key as Key));
    if (unknown) invalid(`TikTok does not take ${unknown} for ${source} events.`);
    const { bytes } = await this.media.read(payload as MediaSource, { maxBytes: MAX_CONVERSION_FILE_BYTES, contentTypes: ['text/csv'] });
    const table = readTable<FileKey>(bytes, { ...CONVERSION_HEADERS, ...Object.fromEntries(allowed.map(key => [key, HEADERS[key]])) } as Record<FileKey, readonly string[]>, payload.columns);
    const usable = (key: Key, value: string): string | undefined => {
      if (!value) return undefined;
      if (key === 'email' || key === 'phone' || key === 'external_id') return hashed(key, value, countryCode, key === 'phone' ? withPlus : undefined);
      return key === 'ip_address' && !address.safeParse(value).success || key === 'lead_id' && !LEAD.test(value) ? undefined : value;
    };
    const finish = (item: Omit<Conversion, 'customer'>, cell: (key: FileKey) => string): Conversion | string => {
      const customer = Object.fromEntries(allowed.map(key => [key, usable(key, cell(key))]).filter(([, value]) => value)) as Record<string, string>, result = { ...item, customer };
      return problem(source, limited, now, result) ?? result;
    };
    return { ...readConversions<FileKey, Conversion>(table, { timeZone, now, defaults: payload.defaults, name: standardName, finish }), unused: table.unused };
  }
}

function given(events: NonNullable<Input['events']>, source: Source, limited: boolean, now: number): Conversion[] {
  return events.map((item, index) => {
    const customer = Object.fromEntries(Object.entries(item.customer).filter(([, value]) => value !== undefined)) as Record<string, string>, extra = (Object.keys(customer) as Key[]).find(key => !KEYS[source].includes(key));
    if (extra) invalid(`Event ${index + 1} (${item.event_name}) has ${extra}, which TikTok does not take for ${source} events.`);
    const result: Conversion = { name: item.event_name, at: Date.parse(item.event_time), id: item.event_id, customer, value: item.value, currency: item.currency, order_id: item.order_id, content_ids: item.content_ids, content_type: item.content_type, url: item.event_source_url }, wrong = problem(source, limited, now, result);
    if (wrong) invalid(`Event ${index + 1} (${item.event_name}) is ${wrong}.`);
    return result;
  });
}

/** What stays the same when the same event is read again. */
const identity = ({ name, at, day, id: own, value, currency, order_id, content_ids, url, customer }: Conversion) => [name, day ?? at, own, value, currency, order_id, content_ids, url, Object.entries(customer).sort(([a], [b]) => a < b ? -1 : 1)];

function wire({ name, at, value, currency, order_id, content_ids, content_type, url, customer: { ip_address, lead_id, ...person } }: Conversion, eventId: string, source: Source, limited: boolean): Record<string, unknown> {
  const properties = Object.entries({ value, currency, order_id, content_ids, content_type }).filter(([, item]) => item !== undefined), user = { ...person, ...(ip_address ? { ip: ip_address } : {}) };
  return {
    event: name, event_time: Math.floor(at / 1000), event_id: eventId, ...(Object.keys(user).length ? { user } : {}), ...(properties.length ? { properties: Object.fromEntries(properties) } : {}),
    ...(source === 'web' ? { page: { url } } : {}), ...(source === 'crm' ? { lead: { lead_id } } : {}), ...(limited ? { limited_data_use: true } : {}),
  };
}

export function tiktokEventTools(provider: TikTokAdsProvider): AnyToolDefinition[] {
  const catalog = { category: 'measurement', exposure: 'standard' } as const;
  return [
    guardedWriteTool({ name: 'tiktok_send_conversion_events', namespace: 'tiktok', provider: 'tiktok', kind: 'create', destructive: true, catalog, sensitiveInputs: ['events'], payload: input,
      description: 'Send conversions such as store sales, phone orders, website purchases or qualified leads to TikTok (Events API), from a CSV or a few events. Pass the file itself: Adport reads and hashes it, so do not open it or copy its contents. TikTok counts store sales up to 28 days old.' }),
    defineTool({ name: 'tiktok_event_sets', namespace: 'tiktok', catalog, annotations: { readOnly: true }, input: z.object({ account_id: accountId }), output: setsOutput,
      description: 'List the event sets of a TikTok account. Store and phone sales go to an offline event set, leads to a CRM event set. For website events, see tiktok_pixels.', handler: query => provider.events.sets(query.account_id) }),
    guardedWriteTool({ name: 'tiktok_create_event_set', namespace: 'tiktok', provider: 'tiktok', kind: 'create', destructive: false, catalog, payload: newSet,
      description: 'Create an event set in TikTok, the place that store sales (offline) or leads (crm) are sent to.' }),
  ];
}
