import { AdportError, BROWSER_DATA, collectConversions, conversionIdentity, conversionIds, conversionInput, conversionPreview, conversionText, defineTool, guardedWriteTool, invalid, knownTimeZone, sendConversions, showNumber, showTime, standardNames, type AnyToolDefinition, type Conversion, type ConversionPayload, type ConversionPlatform, type MediaResolver, type WriteOperation, type WritePlan, type WriteResult } from '@adport/core';
import { z } from 'zod';
import type { TikTokClient } from './client.js';
import type { TikTokMeasurementService } from './measurement.js';
import type { TikTokAdsProvider } from './provider.js';

const accountId = z.string().regex(/^\d+$/), text = z.string(), id = z.union([z.string().min(1), z.number().int().positive().safe()]).transform(String);

const DAY_MS = 86_400_000;
/** App events are left out: TikTok takes them only from advertisers it has chosen. */
const SOURCES = { web: 'Website', offline: 'Store or phone', crm: 'Leads in your CRM' } as const;
type Source = keyof typeof SOURCES;
const EVENTS = ['AddPaymentInfo', 'AddToCart', 'AddToWishlist', 'ApplicationApproval', 'CompleteRegistration', 'Contact', 'CustomizeProduct', 'Download', 'FindLocation', 'InitiateCheckout', 'Lead', 'Purchase', 'Schedule', 'Search', 'StartTrial', 'SubmitApplication', 'Subscribe', 'ViewContent'];
const CURRENCIES = new Set('AED ARS AUD BDT BHD BIF BOB BRL CAD CHF CLP CNY COP CRC CZK DKK DZD EGP EUR GBP GTQ HKD HNL HUF IDR ILS INR ISK JPY KES KHR KRW KWD KZT MAD MOP MXN MYR NGN NIO NOK NZD OMR PEN PHP PKR PLN PYG QAR RON RUB SAR SEK SGD THB TRY TWD UAH USD VES VND ZAR'.split(' '));

/** TikTok refuses requests with more events than batch. */
const platform: ConversionPlatform = {
  id: 'tiktok', label: 'TikTok', batch: 1000, hashed: ['email', 'phone', 'external_id'],
  plain: {
    ...BROWSER_DATA, ttclid: conversionText('ad click', 'ttclid', 'Click ID from the page address'), ttp: conversionText('browser ID', 'ttp', 'Value of the _ttp cookie', 200),
    lead_id: { label: 'lead ID', headers: ['leadid', 'tiktokleadid'], value: z.string().regex(/^[\w-]{5,100}$/), about: 'ID of the lead at TikTok. Required for crm' },
  },
  phone: digits => `+${digits}`, names: standardNames(EVENTS), namesHelp: 'Standard name such as Purchase, Lead or CompleteRegistration. Your own names work for web and crm',
};
/** What TikTok reads from each source. */
const KEYS: Record<Source, readonly string[]> = { web: ['email', 'phone', 'external_id', 'ip_address', 'user_agent', 'ttclid', 'ttp'], offline: ['email', 'phone'], crm: ['lead_id', 'email', 'phone', 'external_id'] };
const platformOf = (source: Source): ConversionPlatform => ({ ...platform, hashed: platform.hashed.filter(key => KEYS[source].includes(key)), plain: Object.fromEntries(Object.entries(platform.plain).filter(([key]) => KEYS[source].includes(key))) });

const input = conversionInput(platform, {
  event_source: z.enum(['web', 'offline', 'crm']).describe('web: website events of a pixel, need event_source_url. offline: sales in a store or by phone. crm: what became of leads from TikTok lead forms'),
  event_source_id: z.string().regex(/^\d+$/).describe('Pixel ID from tiktok_pixels, or event set ID from tiktok_event_sets'),
  limited_data_use: z.boolean().optional().describe('Limited Data Use for people in US states with privacy laws. Only for web'),
  test_event_code: z.string().regex(/^[A-Za-z0-9_-]{1,50}$/).optional().describe('From Test Events in TikTok Events Manager. Shows the events there'),
}).refine(value => !value.limited_data_use || value.event_source === 'web', 'Limited Data Use is only for web');
type Input = ConversionPayload & { event_source: Source; event_source_id: string; limited_data_use?: boolean; test_event_code?: string };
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

  async plan(op: WriteOperation): Promise<WritePlan<WriteResult>> {
    return op.tool === 'tiktok_create_event_set' ? this.create(op.accountId, op.payload as z.infer<typeof newSet>) : this.events(op.accountId, op.payload as unknown as Input);
  }

  private create(account: string, { event_source, name, description, auto_tracking = true }: z.infer<typeof newSet>): WritePlan<WriteResult> {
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

  private async events(account: string, payload: Input): Promise<WritePlan<WriteResult>> {
    const now = Date.now(), { event_source: source, event_source_id: sourceId, limited_data_use: limited = false, test_event_code: testCode } = payload;
    const [{ name, nativeId }, timeZone] = await Promise.all([this.source(account, source, sourceId), this.timeZone(account)]);
    const foreign = (data: object = {}) => Object.keys(data).find(key => (key in platform.plain || (platform.hashed as readonly string[]).includes(key)) && !KEYS[source].includes(key)), column = foreign(payload.columns);
    if (column) invalid(`TikTok does not take ${column} for ${source} events.`);
    for (const [index, { event_name, customer }] of (payload.events ?? []).entries()) {
      const extra = foreign(customer);
      if (extra) invalid(`Event ${index + 1} (${event_name}) has ${extra}, which TikTok does not take for ${source} events.`);
    }
    const collected = await collectConversions(platformOf(source), payload, { media: this.media, timeZone, now, problem: event => problem(source, limited, now, event) }), { found } = collected, total = found.length;
    const late = source === 'offline' ? 0 : found.filter(item => item.at < now - 7 * DAY_MS).length, worthless = found.filter(item => item.name === 'Purchase' && item.value === undefined).length;
    const ids = conversionIds(found, conversionIdentity), events = found.map((item, index) => wire(item, ids[index]!, source, limited));
    return {
      ...conversionPreview(platformOf(source), {
        account, sourceId, source: name, place: source === 'web' ? 'pixel' : 'event set', timeZone, collected, settings: `; ${source}${limited ? '; Limited Data Use' : ''}${testCode ? `; test code ${testCode}` : ''}`,
        fields: [{ label: 'Where', after: SOURCES[source] }, ...(limited ? [{ label: 'Limited Data Use', after: 'On' }] : []), ...(testCode ? [{ label: 'Test code', after: testCode }] : [])],
        notices: [
          ...(source === 'offline' ? ['TikTok counts store sales only for ads that track this event set.'] : []),
          ...(late ? [`${showNumber(late)} of these events ${late === 1 ? 'is' : 'are'} older than 7 days. TikTok counts ${late === 1 ? 'it' : 'them'} only if your attribution window is long enough.`] : []),
          ...(worthless ? [`${showNumber(worthless)} purchase${worthless === 1 ? ' has' : 's have'} no value, so ${worthless === 1 ? 'it is' : 'they are'} missing in the return on ad spend.`] : []),
        ],
      }),
      notes: ['TikTok cannot check events in advance. It decides when you approve.'],
      execute: async () => {
        const received = await sendConversions('TikTok', sourceId, events, platform.batch, async (part, start) => {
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
}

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
