import { AdportError, BROWSER_DATA, collectConversions, conversionIdentity, conversionIds, conversionInput, conversionPreview, conversionText, guardedWriteTool, knownTimeZone, leftOutWarnings, sendConversions, type AnyToolDefinition, type Conversion, type ConversionPayload, type ConversionPlatform, type MediaResolver, type WriteOperation, type WritePlan, type WriteResult } from '@adport/core';
import { z } from 'zod';
import type { XAdsEntities } from './entities.js';
import { xId } from './schemas.js';

const platform: ConversionPlatform = {
  id: 'x', label: 'X', batch: 500, hashed: ['email', 'phone'], phone: digits => `+${digits}`,
  plain: { ...BROWSER_DATA, twclid: conversionText('ad click', 'twclid', 'Click ID from the page address') },
  names: value => value, namesHelp: 'Name, type or ID of an event from x_web_event_tags, such as Purchase',
};
const input = conversionInput(platform, { event_source_id: xId.describe('Pixel ID from Events Manager in X Ads. X does not list it through the API') });
type Input = ConversionPayload & { event_source_id: string };

const tag = z.looseObject({ id: xId, name: z.string(), type: z.string(), deleted: z.boolean() });
type Tag = z.infer<typeof tag>;
const simple = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** X wants the ID of an event that exists in the account. People know its name or type. */
function finder(tags: readonly Tag[]): (value: string) => Tag | undefined {
  const only = (rows: Tag[]) => rows.length === 1 ? rows[0] : undefined;
  return value => tags.find(row => row.id === value) ?? only(tags.filter(row => simple(row.name) === simple(value))) ?? only(tags.filter(row => simple(row.type) === simple(value)));
}

function problem(find: (value: string) => Tag | undefined, { name, customer }: Conversion): string | undefined {
  if (!find(name)) return `with an event that does not match exactly one event of this account (${name})`;
  if (!(customer.email || customer.phone || customer.twclid || (customer.ip_address && customer.user_agent))) return 'without an email, phone or click ID, or an IP address with browser';
  return undefined;
}

function wire({ at, value, currency, content_ids, content_type, url, customer: { email, phone, twclid, ...browser } }: Conversion, eventTag: string, id: string): Record<string, unknown> {
  return {
    conversion_time: new Date(at).toISOString(), event_id: eventTag, conversion_id: id,
    identifiers: [...(twclid ? [{ twclid }] : []), ...(email ? [{ hashed_email: email }] : []), ...(phone ? [{ hashed_phone_number: phone }] : []), ...(Object.keys(browser).length ? [browser] : [])],
    ...(value !== undefined ? { value: String(value), price_currency: currency } : {}), ...(url ? { event_source_url: new URL(url).href } : {}),
    ...(content_ids ? { contents: content_ids.map(item => ({ content_id: item, ...(content_type ? { content_type } : {}) })) } : {}),
  };
}

/** Requests follow X's Conversion API for Web guide, read on 2026-12-25. It names no limit per request, so the 500 of the app conversions guide are used. */
export class XEventService {
  constructor(private readonly entities: XAdsEntities, private readonly media: MediaResolver) {}

  async plan(op: WriteOperation): Promise<WritePlan<WriteResult>> {
    const payload = op.payload as unknown as Input, accountId = op.accountId, pixelId = payload.event_source_id, now = Date.now(), { client } = this.entities;
    const account = await this.entities.getAccount(accountId), timeZone = knownTimeZone(account.timezone), tags = (await client.list(`accounts/${accountId}/web_event_tags`, tag)).filter(row => !row.deleted), find = finder(tags);
    if (!tags.length) throw new AdportError('INVALID_INPUT', 'This account has no website events yet. Create one in Events Manager in X Ads first.');
    // The card shows the name people know. Two events can share it, so then the ID stays.
    const names = (value: string) => { const row = find(value); return row ? find(row.name) === row ? row.name : row.id : value; }, { defaults, events: given } = payload;
    // A file keeps the ID until it is read, because a name in X can be longer than the names that Adport takes.
    const eventId = (value: string) => find(value)?.id ?? value;
    const read = await collectConversions({ ...platform, names: eventId }, { ...payload, ...(defaults?.event_name ? { defaults: { ...defaults, event_name: eventId(defaults.event_name) } } : {}), ...(given ? { events: given.map(event => ({ ...event, event_name: names(event.event_name) })) } : {}) },
      { media: this.media, timeZone, now, problem: event => problem(find, event) });
    const found = read.found.map(event => ({ ...event, name: names(event.name) })), collected = { ...read, found };
    const ids = conversionIds(found, conversionIdentity), events = found.map((event, index) => wire(event, find(event.name)!.id, ids[index]!));
    return {
      ...conversionPreview(platform, { account: accountId, sourceId: pixelId, source: pixelId, timeZone, collected, settings: `; event IDs ${[...new Set(found.map(event => find(event.name)!.id))].join(', ')}` }),
      notes: ['X cannot check events in advance. It decides when you approve.'],
      execute: async () => {
        const received = await sendConversions('X', pixelId, events, platform.batch, async part => (await client.request('POST', `measurement/conversions/${pixelId}`, z.looseObject({ data: z.looseObject({ conversions_processed: z.number().int().nonnegative() }) }), {}, { conversions: part })).data.conversions_processed,
          () => 'Correct the problem and send the same events again. Each one has an ID, which X uses to recognize a copy.');
        return { applied: true, resourceIds: [pixelId], details: { event_source_id: pixelId, events_sent: events.length, events_received: received }, warnings: leftOutWarnings('X', received, events.length) };
      },
    };
  }
}

export function xEventTools(): AnyToolDefinition[] {
  return [guardedWriteTool({ name: 'x_send_conversion_events', namespace: 'x', provider: 'x', kind: 'create', destructive: true, catalog: { category: 'measurement', exposure: 'standard' }, sensitiveInputs: ['events'], payload: input,
    description: 'Send website conversions such as purchases or sign-ups to X (Conversion API), from a CSV or a few events. Each one must match an event from x_web_event_tags. Pass the file itself: Adport reads and hashes it, so do not open it or copy its contents.' })];
}
