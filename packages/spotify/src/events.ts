import { AdportError, BROWSER_DATA, collectConversions, conversionIdentity, conversionIds, conversionInput, conversionNames, conversionPreview, guardedWriteTool, sendConversions, type AnyToolDefinition, type Conversion, type ConversionPayload, type ConversionPlatform, type MediaResolver, type WriteOperation, type WritePreview, type WriteResult } from '@adport/core';
import type { SpotifyAdsClient } from './client.js';
import type { SpotifyMeasurementService } from './measurement.js';
import { spotifyId } from './schemas.js';
import { z } from 'zod';

const EVENTS = ['VIEW', 'PRODUCT', 'CHECK_OUT', 'ADD_TO_CART', 'PURCHASE', 'LEAD', 'SIGN_UP', ...[1, 2, 3, 4, 5].map(place => `CUSTOM_EVENT_${place}`)];
const platform: ConversionPlatform = {
  // Spotify documents no limit per request and refuses all events of a request for a bad one, so requests stay small.
  id: 'spotify', label: 'Spotify', batch: 100, hashed: ['email', 'phone'], phone: digits => `+${digits}`,
  // Spotify only uses the IP address of the browser data.
  plain: { ip_address: BROWSER_DATA.ip_address },
  names: conversionNames(EVENTS, { order: 'PURCHASE', pageview: 'VIEW', pagevisit: 'VIEW', viewcontent: 'PRODUCT', productview: 'PRODUCT', initiatecheckout: 'CHECK_OUT', startcheckout: 'CHECK_OUT', checkoutstarted: 'CHECK_OUT', addcart: 'ADD_TO_CART', completeregistration: 'SIGN_UP' }),
  namesHelp: 'Spotify name such as PURCHASE, LEAD or SIGN_UP, or CUSTOM_EVENT_1 to CUSTOM_EVENT_5 for your own',
};
const WHERE = { web: 'Website', app: 'App', offline: 'Offline' } as const;
const input = conversionInput(platform, {
  event_source_id: spotifyId.describe('Dataset ID from spotify_datasets'),
  event_source: z.enum(['web', 'app', 'offline']).describe('offline: sales in a store, by phone or by email'),
});
type Input = ConversionPayload & { event_source_id: string; event_source: keyof typeof WHERE };

const DAY_MS = 86_400_000, CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
function problem(now: number, { name, at, value, currency, customer }: Conversion): string | undefined {
  if (at > now + 60_000) return 'in the future';
  if (at < now - 30 * DAY_MS) return 'older than 30 days, which Spotify does not take';
  if (!EVENTS.includes(name)) return 'with an event name Spotify does not know. For your own events, use CUSTOM_EVENT_1 to CUSTOM_EVENT_5';
  if (!Object.keys(customer).length) return 'without an email, phone or IP address';
  if (name === 'PURCHASE' && (!value || !currency)) return 'without a value above 0 and a currency, which Spotify needs for purchases';
  if (value !== undefined && !currency) return 'with a value but no currency';
  if (currency && !CURRENCIES.has(currency)) return `in a currency that does not exist (${currency})`;
  return undefined;
}

const wire = ({ name, at, value, currency, url, customer: { email, phone, ip_address } }: Conversion, id: string, source: Input['event_source']): Record<string, unknown> => ({
  event_name: name, event_id: id, event_time: new Date(at).toISOString(), action_source: source.toUpperCase(), ...(url ? { event_source_url: url } : {}),
  user_data: { ...(ip_address ? { ip_address } : {}), ...(email ? { hashed_emails: [email] } : {}), ...(phone ? { hashed_phone_number: phone } : {}) },
  ...(value !== undefined && currency ? { event_details: { currency, amount: value } } : {}),
});

/** The request follows Spotify's CAPI Setup Guide, read on 2026-12-25. The 30 days, the amount above 0 and phone numbers with a plus come from partners of Spotify. */
export class SpotifyEventService {
  constructor(private readonly client: SpotifyAdsClient, private readonly measurement: SpotifyMeasurementService, private readonly media: MediaResolver) {}

  async plan(op: WriteOperation): Promise<Omit<WritePreview, 'serverValidated'> & { execute(): Promise<WriteResult> }> {
    const payload = op.payload as unknown as Input, { event_source: where, event_source_id: dataset } = payload, now = Date.now(), timeZone = 'UTC'; // Spotify does not say which time zone an account uses.
    const { connectionId, name, key } = await this.measurement.eventSource(op.accountId, dataset);
    const collected = await collectConversions(platform, payload, { media: this.media, timeZone, now, problem: event => problem(now, event) }), { found } = collected;
    const ids = conversionIds(found, conversionIdentity), events = found.map((event, index) => wire(event, ids[index]!, where));
    return {
      ...conversionPreview(platform, { account: op.accountId, sourceId: dataset, source: name, place: 'dataset', timeZone, collected, settings: `; ${where}`, fields: [{ label: 'Where', after: WHERE[where] }] }),
      notes: ['Adport checked these events by itself. Spotify decides when you approve.'],
      execute: async () => {
        const received = await sendConversions('Spotify', dataset, events, platform.batch, async part => { await this.client.events(key, connectionId, part); return part.length; },
          () => 'Correct the problem and send the same events again. Each one has an ID, so Spotify can recognize copies. It only takes events from the last 30 days.');
        return { applied: true, resourceIds: [dataset], details: { event_source_id: dataset, event_source: where, events_sent: events.length, events_received: received } };
      },
    };
  }
}

export function spotifyEventTools(): AnyToolDefinition[] {
  return [guardedWriteTool({ name: 'spotify_send_conversion_events', namespace: 'spotify', provider: 'spotify', kind: 'create', destructive: true, catalog: { category: 'measurement', exposure: 'standard' }, sensitiveInputs: ['events'], payload: input,
    description: 'Send conversions such as website purchases, store sales, phone orders or sign-ups of the last 30 days to Spotify (Conversions API), from a CSV or a few events. Pass the file itself: Adport reads and hashes it, so do not open it or copy its contents. The dataset needs a CAPI integration with a credential stored in Adport.' })];
}
