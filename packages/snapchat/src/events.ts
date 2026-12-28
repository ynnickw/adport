import { AdportError, BROWSER_DATA, collectConversions, conversionIdentity, conversionIds, conversionInput, conversionNames, conversionPreview, conversionText, guardedWriteTool, knownTimeZone, sendConversions, showTime, type AnyToolDefinition, type Conversion, type ConversionPayload, type ConversionPlatform, type MediaResolver, type WriteOperation } from '@adport/core';
import { z } from 'zod';
import type { SnapchatAdsClient } from './client.js';
import type { SnapchatPlan } from './creatives.js';
import type { SnapchatManagementService } from './management.js';
import { accountSchema, snapchatId } from './schemas.js';

/** App events are left out, because they need data that only the app has. */
const EVENTS = ['PURCHASE', 'SAVE', 'START_CHECKOUT', 'ADD_CART', 'VIEW_CONTENT', 'ADD_BILLING', 'SIGN_UP', 'SEARCH', 'PAGE_VIEW', 'SUBSCRIBE', 'AD_CLICK', 'AD_VIEW', 'COMPLETE_TUTORIAL', 'LEVEL_COMPLETE', 'INVITE', 'LOGIN', 'SHARE', 'RESERVE', 'ACHIEVEMENT_UNLOCKED', 'ADD_TO_WISHLIST', 'SPENT_CREDITS', 'RATE', 'START_TRIAL', 'LIST_VIEW', ...[1, 2, 3, 4, 5].map(place => `CUSTOM_EVENT_${place}`)];
const CURRENCIES = new Set('USD AED AUD BGN BRL CAD CHF CLP CNY COP CZK DKK EGP EUR GBP GIP HKD HRK HUF IDR ILS INR JPY KRW KWD KZT LBP MXN MYR NGN NOK NZD PEN PHP PKR PLN QAR RON RUB SAR SEK SGD THB TRY TWD TZS UAH VND ZAR ALL BHD DZD GHS IQD ISK JOD KES MAD OMR XOF'.split(' '));
const platform: ConversionPlatform = {
  id: 'snapchat', label: 'Snapchat', batch: 2000, hashed: ['email', 'phone', 'external_id'],
  plain: { ...BROWSER_DATA, sc_click_id: { ...conversionText('ad click', 'scclickid', 'Click ID, ScCid in the page address'), headers: ['scclickid', 'sccid'] }, sc_cookie1: { ...conversionText('browser ID', 'sccookie1', 'Value of the _scid cookie'), headers: ['sccookie1', 'scid'] } },
  names: conversionNames(EVENTS, { order: 'PURCHASE', completeregistration: 'SIGN_UP', initiatecheckout: 'START_CHECKOUT', checkoutstarted: 'START_CHECKOUT', addtocart: 'ADD_CART', addpaymentinfo: 'ADD_BILLING', pagevisit: 'PAGE_VIEW' }),
  namesHelp: 'Snapchat name such as PURCHASE, SIGN_UP or RESERVE, or CUSTOM_EVENT_1 to CUSTOM_EVENT_5 for your own',
};
const input = conversionInput(platform, {
  event_source_id: snapchatId.describe('Pixel ID from snapchat_pixels'),
  event_source: z.enum(['web', 'offline']).describe('web: website events, need event_source_url. offline: sales in a store, by phone or by email'),
  test_event_code: z.string().regex(/^[A-Za-z0-9_-]{1,50}$/).optional().describe('Any code. Snapchat then only checks the events and does not count them'),
});
type Input = ConversionPayload & { event_source_id: string; event_source: 'web' | 'offline'; test_event_code?: string };

const DAY_MS = 86_400_000, MAX_AGE = { web: 7, offline: 28 } as const;
/** Snapchat refuses a request for one event like these, or takes it and never uses it. */
function problem(source: Input['event_source'], now: number, { name, at, value, currency, url, customer }: Conversion): string | undefined {
  if (at < now - MAX_AGE[source] * DAY_MS) return `older than ${MAX_AGE[source]} days, which Snapchat does not count`;
  if (!EVENTS.includes(name)) return 'with an event name Snapchat does not know. For your own events, use CUSTOM_EVENT_1 to CUSTOM_EVENT_5';
  if (!(customer.email || customer.phone || (source === 'web' && customer.ip_address && customer.user_agent))) return source === 'web' ? 'without an email or phone, or an IP address with browser' : 'without a usable email or phone number';
  if (source === 'web' && !url) return 'without event_source_url, which Snapchat needs for websites';
  if (name === 'PURCHASE' && (value === undefined || !currency)) return 'without a value and currency, which Snapchat needs for purchases';
  if (currency && !CURRENCIES.has(currency)) return `in a currency Snapchat does not take (${currency})`;
  return undefined;
}

function wire({ name, at, value, currency, order_id, content_ids, content_type, url, customer: { email, phone, ip_address, user_agent, ...person } }: Conversion, id: string, source: Input['event_source']): Record<string, unknown> {
  const data = Object.fromEntries(Object.entries({ value, currency, order_id, content_ids, content_type }).filter(([, item]) => item !== undefined));
  return {
    event_name: name, event_time: at, event_id: id, action_source: source.toUpperCase(), ...(url ? { event_source_url: url } : {}),
    user_data: { ...(email ? { em: [email] } : {}), ...(phone ? { ph: [phone] } : {}), ...person, ...(ip_address ? { client_ip_address: ip_address } : {}), ...(user_agent ? { client_user_agent: user_agent } : {}) },
    ...(Object.keys(data).length ? { custom_data: data } : {}),
  };
}

/** Requests, limits and answers follow Snapchat's Conversions API pages (Using the API, Parameters, Offline Events, Verify Set Up), read on 2026-12-25. */
export class SnapchatEventService {
  constructor(private readonly client: SnapchatAdsClient, private readonly management: SnapchatManagementService, private readonly media: MediaResolver) {}

  async plan(op: WriteOperation): Promise<SnapchatPlan> {
    const payload = op.payload as unknown as Input, account = op.accountId, { event_source: source, event_source_id: pixelId, test_event_code: test } = payload, now = Date.now();
    const [accounts, pixels] = await Promise.all([this.client.collection(`adaccounts/${account}`, 'adaccounts', 'adaccount', accountSchema), this.management.pixels(account)]);
    const pixel = pixels.items.find(row => row.id === pixelId), timeZone = knownTimeZone(accounts.find(row => row.id === account)?.timezone);
    if (!pixel) throw new AdportError('INVALID_INPUT', 'This account has no pixel with this ID. snapchat_pixels shows them.');
    const collected = await collectConversions(platform, payload, { media: this.media, timeZone, now, problem: event => problem(source, now, event) }), { found } = collected;
    const ids = conversionIds(found, conversionIdentity), events = found.map((event, index) => wire(event, ids[index]!, source)), name = typeof pixel.name === 'string' ? pixel.name : pixelId;
    const preview = conversionPreview(platform, { account, sourceId: pixelId, source: name, timeZone, collected, settings: `; ${source}${test ? `; test code ${test}` : ''}`,
      fields: [{ label: 'Where', after: source === 'web' ? 'Website' : 'Store, phone or email' }, ...(test ? [{ label: 'Test code', after: test }] : [])] });
    return {
      ...preview, ...(test ? { review: { ...preview.review!, title: 'Test conversions', notices: ['Snapchat only checks these events. It does not count them.', ...preview.review!.notices.slice(1)] } } : {}),
      notes: ['Adport checked these events by itself. Snapchat decides when you approve.'],
      execute: async () => {
        await sendConversions('Snapchat', pixelId, events, platform.batch, async (part, start) => {
          await this.client.events(pixelId, { data: part, ...(test ? { test_event_code: test } : {}) }, place => {
            const event = found[start + place - 1];
            return event ? `The ${event.name} of ${showTime(event.at, timeZone)}${event.order_id ? `, order ${event.order_id}` : ''}` : `Event ${place}`;
          });
          return part.length;
        });
        return { applied: true, resourceIds: [pixelId], details: { event_source: source, event_source_id: pixelId, events_sent: events.length, ...(test ? { test: true } : {}) } };
      },
    };
  }
}

export function snapchatEventTools(): AnyToolDefinition[] {
  return [guardedWriteTool({ name: 'snapchat_send_conversion_events', namespace: 'snapchat', provider: 'snapchat', kind: 'create', destructive: true, catalog: { category: 'measurement', exposure: 'standard' }, sensitiveInputs: ['events'], payload: input,
    description: 'Send conversions such as website purchases, store sales, phone orders or sign-ups to Snapchat (Conversions API), from a CSV or a few events. Pass the file itself: Adport reads and hashes it, so do not open it or copy its contents. Snapchat counts website events up to 7 days old and store sales up to 28.' })];
}
