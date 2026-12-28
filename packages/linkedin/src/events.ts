import { AdportError, CONVERSION_HEADERS, CONVERSION_KEYS, LIST_HEADERS, MAX_CONVERSION_FILE_BYTES, PERSON_HEADERS, PERSON_LABELS, contentHash, conversionFields, conversionIds, conversionReview, countryCodeField, currencyField, fileFields, fromFile, guardedWriteTool, hashed, isHash, normalized, personField, readConversions, readTable, reasons, sendConversions, showTime, type AnyToolDefinition, type Conversion, type MediaResolver, type MediaSource, type ReviewField, type WriteOperation, type WritePreview, type WriteResult } from '@adport/core';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { LINKEDIN_CONVERSION_EVENTS_VERSION, type LinkedInAdsClient } from './client.js';
import type { LinkedInMeasurementService } from './measurement.js';
import { permitted, requireScope, statusOf } from './permissions.js';
import { linkedinId as id } from './schemas.js';

type Plan = Omit<WritePreview, 'serverValidated'> & { execute(): Promise<WriteResult> };
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const number = (value: number) => value.toLocaleString('en');

/** LinkedIn takes this many events in one request, and refuses all of them if one is wrong. */
const BATCH = 5000, DAY_MS = 86_400_000;

const HASHED = ['email', 'phone', 'first_name', 'last_name', 'external_id', 'ip_address'] as const, PLAIN = ['li_fat_id', 'android_ad_id', 'lead_id', 'company', 'job_title', 'country'] as const;
const KEYS = [...HASHED, ...PLAIN] as const;
type Key = typeof KEYS[number];
type Customer = Partial<Record<Key, string>>;
const LABELS: Record<Key, string> = {
  email: PERSON_LABELS.email, phone: PERSON_LABELS.phone, first_name: PERSON_LABELS.first_name, last_name: PERSON_LABELS.last_name, external_id: PERSON_LABELS.external_id, country: PERSON_LABELS.country, company: PERSON_LABELS.company, job_title: PERSON_LABELS.job_title,
  ip_address: 'IP address', li_fat_id: 'ad click', android_ad_id: 'Android advertising ID', lead_id: 'lead ID',
};
const HEADERS: Record<Key, readonly string[]> = {
  email: PERSON_HEADERS.email, phone: PERSON_HEADERS.phone, first_name: PERSON_HEADERS.first_name, last_name: PERSON_HEADERS.last_name, external_id: PERSON_HEADERS.external_id, country: PERSON_HEADERS.country,
  company: LIST_HEADERS.company, job_title: LIST_HEADERS.job_title, ip_address: ['ip', 'ipaddress', 'clientipaddress'], li_fat_id: ['lifatid', 'linkedinclickid'], android_ad_id: ['androidadid', 'googleaid', 'gaid', 'aaid'], lead_id: ['leadid', 'linkedinleadid', 'leadgenformresponse'],
};

const LEAD = /^(?:urn:li:leadGenFormResponse:)?([\w-]{5,200})$/, ipv4 = z.ipv4();
/** The form LinkedIn wants, or nothing when it cannot use the value. Its own results stay the same. */
function usable(key: Key, raw: string, countryCode?: string): string | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  switch (key) {
    case 'ip_address': return isHash(value) ? value.toLowerCase() : ipv4.safeParse(value).success ? createHash('sha256').update(value).digest('hex') : undefined;
    case 'li_fat_id': return /^[\w-]{5,200}$/.test(value) ? value : undefined;
    case 'android_ad_id': return normalized('mobile_ad_id', value);
    case 'lead_id': { const lead = LEAD.exec(value)?.[1]; return lead && `urn:li:leadGenFormResponse:${lead}`; }
    case 'company': case 'job_title': return value.normalize('NFC').replace(/\s+/g, ' ').slice(0, 100).trim();
    case 'country': return normalized(key, value)?.toUpperCase();
    default: return hashed(key, value, countryCode);
  }
}
const field = (key: Key, message: string) => z.string().min(1).max(320).transform((value, context) => {
  const result = usable(key, value);
  if (result === undefined) { context.addIssue({ code: 'custom', message }); return z.NEVER; }
  return result;
}).optional();

const event = z.object({
  event_time: conversionFields.event_time, event_id: z.string().min(1).max(200).optional().describe('The same ID your Insight Tag sends for this event, so LinkedIn counts it once'),
  customer: z.object({
    email: personField('email'), phone: personField('phone').describe('With country code'), first_name: personField('first_name'), last_name: personField('last_name'), external_id: personField('external_id').describe('Your own customer ID'),
    ip_address: field('ip_address', 'LinkedIn takes IPv4 addresses only'), li_fat_id: field('li_fat_id', 'This is not a click ID').describe('Click ID from the page address'), android_ad_id: field('android_ad_id', 'This is not an advertising ID').describe('Advertising ID of an Android phone'),
    lead_id: field('lead_id', 'This is not a lead ID').describe('ID of the lead from a LinkedIn lead form'), company: field('company', 'This value cannot be used'), job_title: field('job_title', 'This value cannot be used'), country: field('country', 'Use a two-letter country code, such as DE'),
  }).strict(),
  value: conversionFields.value, currency: conversionFields.currency, order_id: conversionFields.order_id,
}).strict();
const FILE_KEYS = [...CONVERSION_KEYS.filter(key => key !== 'event_source_url'), ...KEYS] as const;
type FileKey = Exclude<typeof CONVERSION_KEYS[number], 'event_source_url'> | Key;

const zone = z.string().max(60).refine(value => { try { return Boolean(new Intl.DateTimeFormat('en', { timeZone: value })); } catch { return false; } }, 'Use the name of a time zone, such as Europe/Berlin');
const input = z.object({
  conversion_id: id.describe('From linkedin_conversions. Its source must be CONVERSIONS_API'),
  ...fileFields,
  columns: z.partialRecord(z.enum(FILE_KEYS), z.string().min(1).max(200)).optional().describe('Header of a column with an unusual name'),
  event_name: z.string().trim().min(1).max(50).optional().describe('For a file with several kinds of events: sends only the rows with this event name'),
  defaults: z.object({ currency: currencyField.optional() }).strict().optional().describe('For a file, where a row has no value of its own'),
  phone_country_code: countryCodeField, time_zone: zone.optional().describe('For times in a file without an offset, such as Europe/Berlin. Otherwise UTC'),
  events: z.array(event).min(1).max(1000).optional().describe('Only for a few events. Prefer a file'),
}).superRefine((value, context) => {
  const issue = (message: string) => context.addIssue({ code: 'custom', message });
  if (Number(Boolean(value.media_id)) + Number(Boolean(value.file_path)) + Number(Boolean(value.events)) !== 1) issue('Pass one of media_id, file_path or events');
  if (fromFile(value) && !value.expected_sha256) issue('A file needs expected_sha256');
});
type Input = z.infer<typeof input>;

/** LinkedIn uses names only as a pair, and work and country only together with them. */
function matching({ first_name, last_name, company, job_title, country, ...person }: Customer): Customer {
  return first_name && last_name ? { ...person, first_name, last_name, ...(company ? { company } : {}), ...(job_title ? { job_title } : {}), ...(country ? { country } : {}) } : person;
}
function problem(now: number, { at, value, currency, customer }: Conversion): string | undefined {
  if (at > now + 60_000) return 'in the future';
  if (at < now - 90 * DAY_MS) return 'older than 90 days, which LinkedIn does not take';
  if (!Object.keys(customer).length) return 'without an email, phone, full name, click ID or other data to match a person';
  if (value !== undefined && !currency) return 'with a value but no currency';
  return undefined;
}
/** For example "Qualified lead" for QUALIFIED_LEAD. */
const spoken = (type: string) => type.charAt(0) + type.slice(1).toLowerCase().replaceAll('_', ' ');

/**
 * Sends conversions to a rule. Requests, limits and answers follow LinkedIn's Conversions API guide, schema and FAQ, read on
 * 2026-12-24. LinkedIn has no dry run and gives the permission only after a review, so sending is covered by simulated answers only.
 */
export class LinkedInEventService {
  constructor(private readonly client: LinkedInAdsClient, private readonly measurement: LinkedInMeasurementService, private readonly media: MediaResolver) {}
  supports(tool: string): boolean { return tool === 'linkedin_send_conversion_events'; }

  async plan(op: WriteOperation): Promise<Plan> {
    const now = Date.now(), account = op.accountId, payload = op.payload as unknown as Input, timeZone = payload.time_zone ?? 'UTC';
    const [{ conversion: rule }] = await Promise.all([this.measurement.getConversion(account, payload.conversion_id), requireScope(this.client, 'rw_conversions')]);
    if (rule.conversionMethod !== 'CONVERSIONS_API') invalid(`"${rule.name}" counts visits to your website through the Insight Tag. To send conversions, use one with the source CONVERSIONS_API. linkedin_create_conversion makes one.`);
    if (!rule.enabled) invalid(`"${rule.name}" is switched off, so LinkedIn takes no events for it. Switch it on with linkedin_update_conversion first.`);
    const kind = spoken(rule.type), { found, skipped, unused } = payload.events ? { found: given(payload.events, kind, now), skipped: new Map<string, number>(), unused: [] } : await this.file(payload, kind, timeZone, now);
    const { names, fields: summary } = conversionReview(found, timeZone), total = found.length;
    if (names.size > 1) invalid(`The file has several kinds of events (${[...names.keys()].slice(0, 5).join(', ')}), and "${rule.name}" counts one kind: ${kind}. Pass event_name to send only the rows with that name.`);
    const used = new Set(found.flatMap(item => Object.keys(item.customer))), keys = KEYS.filter(key => used.has(key)), plain = keys.filter(key => (PLAIN as readonly string[]).includes(key)), matched = keys.map(key => LABELS[key]).join(', ');
    const ids = conversionIds(found, identity), events = found.map((item, index) => wire(payload.conversion_id, item, ids[index]!)), campaigns = rule.associatedCampaigns ?? rule.campaigns, worthless = found.filter(item => item.value === undefined).length;
    const fields: ReviewField[] = [
      ...summary, ...(names.has(kind) ? [] : [{ label: 'Counted as', after: kind }]), { label: 'Matched by', after: matched.charAt(0).toUpperCase() + matched.slice(1) },
      ...(skipped.size ? [{ label: 'Left out', after: reasons(skipped) }] : []), ...(unused.length ? [{ label: 'Columns not used', after: unused.join(', ') }] : []),
    ];
    const last = (count: number) => { const { at, order_id } = found[count - 1]!; return `${showTime(at, timeZone)}${order_id ? `, order ${order_id}` : ''}`; };
    const change = `+ ${total} events to conversion ${payload.conversion_id}; prepared events ${contentHash(found.map(identity))}`;
    return {
      summary: `Send ${number(total)} conversion event${total === 1 ? '' : 's'} to LinkedIn conversion "${rule.name}"`, coercions: [], budgetDeltas: [],
      changes: [change], fingerprint: change,
      review: { provider: 'linkedin', accountId: account, kind: 'create', title: 'Send conversions', subject: rule.name, fields, notices: [
        'LinkedIn uses these events for reports and to optimize your ads. They cannot be taken back.',
        `Adport hashes the data before it goes to LinkedIn${plain.length ? `, except: ${plain.map(key => LABELS[key]).join(', ')}` : ''}. You need the right to use it for ads.`,
        'Send each event only once. LinkedIn may count it again if you send it twice.',
        ...(campaigns && !campaigns.length ? ['No campaign uses this conversion yet, so LinkedIn cannot credit the events to your ads. Connect one with linkedin_set_campaign_conversion first.'] : []),
        ...(['FIXED', 'NO_VALUE'].includes(rule.valueType ?? '') && worthless < total ? [`LinkedIn ignores these values. This conversion ${rule.valueType === 'FIXED' ? `always counts ${rule.value ? `${rule.value.amount} ${rule.value.currencyCode}` : 'a fixed value'}` : 'has no value'}.`] : []),
        ...(rule.type === 'PURCHASE' && worthless && !['FIXED', 'NO_VALUE'].includes(rule.valueType ?? '') ? [`${number(worthless)} purchase${worthless === 1 ? ' has' : 's have'} no value, so ${worthless === 1 ? 'it is' : 'they are'} missing in the return on ad spend.`] : []),
        'It can take up to 72 hours until the events show in reports.',
      ] },
      notes: ['LinkedIn cannot check events in advance. It decides when you approve.'],
      execute: async () => {
        let sent = 0, unclear = false;
        const received = await sendConversions('LinkedIn', payload.conversion_id, events, BATCH, async (part, start) => {
          sent = start;
          try { return part.length - (await permitted(this.client.batchCreate('conversionEvents', part, LINKEDIN_CONVERSION_EVENTS_VERSION), 'rw_conversions')).length; } catch (error) {
            unclear = !(error instanceof AdportError) || error.code === 'PROVIDER_ERROR' && !(Number(statusOf(error)) < 500);
            // LinkedIn names the event by its place in the request, which says nothing to the person who sent a file.
            const { batch_index: place, batch_problem: reason } = (error instanceof AdportError ? error.details ?? {} : {}) as { batch_index?: number; batch_problem?: string };
            throw place !== undefined && found[start + place] ? new AdportError('PROVIDER_ERROR', `LinkedIn refused these events because of the one of ${last(start + place + 1)} (${reason}).`, (error as AdportError).details) : error;
          }
        }, () => {
          const [has, rest] = sent ? [`LinkedIn has the first ${number(sent)} events of your list, up to the one of ${last(sent)}. `, 'only the rest'] : ['', 'the events again'];
          return `${has}${unclear ? `It is not known whether it took ${sent ? 'the next ones' : 'them'}. Check the conversion in LinkedIn Campaign Manager before you send ${rest}.` : `Correct the problem and send ${rest}.`} LinkedIn may count an event again if you send it twice.`;
        });
        return { applied: true, resourceIds: [payload.conversion_id], details: { conversion_id: payload.conversion_id, events_sent: total, events_received: received }, ...(received < total ? { warnings: [`LinkedIn took ${number(received)} of ${number(total)} events.`] } : {}) };
      },
    };
  }

  private async file(payload: Input, kind: string, timeZone: string, now: number): Promise<{ found: Conversion[]; skipped: Map<string, number>; unused: string[] }> {
    const { bytes } = await this.media.read(payload as MediaSource, { maxBytes: MAX_CONVERSION_FILE_BYTES, contentTypes: ['text/csv'] }), { event_source_url: _page, ...known } = CONVERSION_HEADERS;
    const table = readTable<FileKey>(bytes, { ...known, ...HEADERS }, payload.columns);
    const finish = (item: Omit<Conversion, 'customer'>, cell: (key: Key) => string): Conversion | string => {
      if (payload.event_name && item.name.toLowerCase() !== payload.event_name.toLowerCase()) return `with another event name than ${payload.event_name}`;
      const customer = matching(Object.fromEntries(KEYS.map(key => [key, usable(key, cell(key), payload.phone_country_code)]).filter(([, value]) => value)) as Customer), result = { ...item, customer: customer as Record<string, string> };
      return problem(now, result) ?? result;
    };
    return { ...readConversions<Key, Conversion>(table, { timeZone, now, defaults: { event_name: kind, ...payload.defaults }, name: value => value.toLowerCase() === kind.toLowerCase() ? kind : value, finish }), unused: table.unused };
  }
}

function given(events: NonNullable<Input['events']>, kind: string, now: number): Conversion[] {
  return events.map(({ event_time, event_id, customer, value, currency, order_id }, index) => {
    const result: Conversion = { name: kind, at: Date.parse(event_time), id: event_id, value, currency, order_id, customer: matching(Object.fromEntries(Object.entries(customer).filter(([, item]) => item !== undefined))) as Record<string, string> }, wrong = problem(now, result);
    if (wrong) invalid(`Event ${index + 1} is ${wrong}.`);
    return result;
  });
}

/** What stays the same when the same event is read again. */
const identity = ({ name, at, day, id: own, value, currency, order_id, customer }: Conversion) => [name, day ?? at, own, value, currency, order_id, Object.entries(customer).sort(([a], [b]) => a < b ? -1 : 1)];

const ID_TYPES = { email: 'SHA256_EMAIL', phone: 'SHA256_PHONE', li_fat_id: 'LINKEDIN_FIRST_PARTY_ADS_TRACKING_UUID', ip_address: 'SHA256_IP_ADDRESS', android_ad_id: 'GOOGLE_AID' } as const;
function wire(rule: string, { at, value, currency, customer }: Conversion, eventId: string): Record<string, unknown> {
  const person = customer as Customer, ids = Object.entries(ID_TYPES).flatMap(([key, idType]) => person[key as Key] ? [{ idType, idValue: person[key as Key] }] : []);
  return {
    conversion: `urn:lla:llaPartnerConversion:${rule}`, conversionHappenedAt: at, eventId,
    ...(value === undefined ? {} : { conversionValue: { currencyCode: currency, amount: value.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 6 }) } }),
    user: {
      userIds: ids, ...(person.lead_id ? { lead: person.lead_id } : {}), ...(person.external_id ? { externalIds: [person.external_id] } : {}),
      ...(person.first_name ? { userInfo: { hashedFirstName: person.first_name, hashedLastName: person.last_name, ...(person.company ? { companyName: person.company } : {}), ...(person.job_title ? { title: person.job_title } : {}), ...(person.country ? { countryCode: person.country } : {}) } } : {}),
    },
  };
}

export function linkedinEventTools(): AnyToolDefinition[] {
  return [guardedWriteTool({ name: 'linkedin_send_conversion_events', namespace: 'linkedin', provider: 'linkedin', kind: 'create', destructive: true, catalog: { category: 'measurement', exposure: 'standard' }, sensitiveInputs: ['events'], payload: input,
    description: 'Send conversions such as qualified leads, phone orders or store sales to a LinkedIn conversion (Conversions API), from a CSV or a few events. Pass the file itself: Adport reads and hashes it, so do not open it or copy its contents. LinkedIn takes events up to 90 days old. Needs a conversion with the source CONVERSIONS_API.' })];
}
