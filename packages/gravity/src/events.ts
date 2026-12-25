import { AdportError, BROWSER_DATA, LocalMediaResolver, collectConversions, conversionIdentity, conversionIds, conversionInput, conversionNames, conversionPreview, conversionText, guardedWriteTool, sendConversions, type AnyToolDefinition, type Conversion, type ConversionPayload, type ConversionPlatform, type MediaResolver, type WriteOperation, type WritePreview, type WriteResult } from '@adport/core';
import { z } from 'zod';
import type { GravityClient } from './client.js';
import type { GravityAdvertiser } from './schemas.js';

const EVENTS = ['Purchase', 'Lead', 'CompleteRegistration', 'Subscribe', 'StartTrial', 'InitiateCheckout', 'AddToCart', 'Contact', 'Schedule', 'AddPaymentInfo', 'AddToWishlist', 'SubmitApplication', 'ViewContent', 'Search', 'CustomizeProduct', 'FindLocation', 'Donate', 'PageView', 'AppInstall', 'AppOpen', 'InAppPurchase'];
const platform: ConversionPlatform = {
  id: 'gravity', label: 'Gravity', batch: 1000, hashed: ['email', 'phone', 'external_id'],
  plain: { ...BROWSER_DATA, grclid: conversionText('ad click', 'grclid', 'Click ID from the page address'), visitor_id: conversionText('visitor ID', 'visitorid', 'visitor_id from the Gravity pixel') },
  names: conversionNames(EVENTS, { order: 'Purchase', signup: 'CompleteRegistration', startcheckout: 'InitiateCheckout', checkoutstarted: 'InitiateCheckout', addcart: 'AddToCart' }),
  namesHelp: 'Standard name such as Purchase, Lead or CompleteRegistration, or your own',
};
const WHERE = { website: 'Website', app: 'App', email: 'Email', phone_call: 'Phone', chat: 'Chat', physical_store: 'Store', other: 'Other' } as const;
const input = conversionInput(platform, {
  event_source: z.enum(['website', 'app', 'email', 'phone_call', 'chat', 'physical_store', 'other']).describe('Where the events happened'),
  test_event_code: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).optional().describe('Gravity then only checks the events. A code from Events Manager also completes the test there'),
});
type Input = ConversionPayload & { event_source: keyof typeof WHERE; test_event_code?: string };

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
function problem(now: number, { at, value, currency, customer }: Conversion): string | undefined {
  if (at > now + 60_000) return 'in the future';
  if (!Object.keys(customer).length) return 'without an email, phone, click ID or other data to match a person';
  // Gravity would read an amount without a currency as US dollars.
  if (value !== undefined && !currency) return 'with a value but no currency';
  if (currency && !CURRENCIES.has(currency)) return `in a currency that does not exist (${currency})`;
  return undefined;
}

function wire({ name, at, value, currency, order_id, content_ids, url, customer: { email, phone, ip_address, user_agent, ...person } }: Conversion, id: string, source: Input['event_source']): Record<string, unknown> {
  const data = { ...(value !== undefined ? { value, currency } : {}), ...(order_id ? { order_id } : {}), ...(content_ids ? { contents: content_ids.map(item => ({ id: item })) } : {}) };
  return {
    event_name: name, event_time: Math.floor(at / 1000), event_id: id, action_source: source, ...(url ? { event_source_url: url } : {}),
    user_data: { ...(email ? { em: [email] } : {}), ...(phone ? { ph: [phone] } : {}), ...person, ...(ip_address ? { client_ip_address: ip_address } : {}), ...(user_agent ? { client_user_agent: user_agent } : {}) },
    ...(Object.keys(data).length ? { custom_data: data } : {}),
  };
}

/** Requests, limits and answers follow Gravity's page "Track conversions", read on 2026-12-25. */
export async function planGravityEvents(op: WriteOperation, { client, advertiser, media = new LocalMediaResolver(), timeZone }: { client: Partial<Pick<GravityClient, 'events'>>; advertiser: GravityAdvertiser; media?: MediaResolver; timeZone: string }): Promise<Omit<WritePreview, 'serverValidated'> & { execute(): Promise<WriteResult> }> {
  if (!client.events) throw new AdportError('INVALID_INPUT', 'Gravity takes conversions only with an API key, not with a Gravity login. Connect Gravity with an API key that has the conversions scope.');
  const payload = op.payload as unknown as Input, { event_source: where, test_event_code: test } = payload, account = advertiser.advertiser_id, now = Date.now();
  const collected = await collectConversions(platform, payload, { media, timeZone, now, problem: event => problem(now, event) }), { found } = collected;
  const ids = conversionIds(found, conversionIdentity), events = found.map((event, index) => wire(event, ids[index]!, where));
  const preview = conversionPreview(platform, { account, sourceId: account, source: advertiser.name || account, place: 'account', timeZone, collected, settings: `; ${where}${test ? `; test code ${test}` : ''}`,
    fields: [{ label: 'Where', after: WHERE[where] }, ...(test ? [{ label: 'Test code', after: test }] : [])] });
  return {
    ...preview, ...(test ? { review: { ...preview.review!, title: 'Test conversions', notices: ['Gravity only checks these events. It does not count them.', ...preview.review!.notices.slice(1)] } } : {}),
    notes: ['Adport checked these events by itself. Gravity decides when you approve.'],
    execute: async () => {
      const refused: string[] = [];
      const received = await sendConversions('Gravity', account, events, platform.batch, async part => {
        const { accepted, errors } = await client.events!({ data: part, ...(test ? { test_event_code: test } : {}) });
        refused.push(...errors);
        if (!accepted) throw new AdportError('PROVIDER_ERROR', `Gravity took none of the events. ${errors[0] ?? ''}`.trim());
        return accepted;
      });
      return { applied: true, resourceIds: [account], details: { event_source: where, events_sent: events.length, events_received: received, ...(refused.length ? { events_refused: refused.length, reasons: [...new Set(refused)].slice(0, 5) } : {}), ...(test ? { test: true } : {}) } };
    },
  };
}

export function gravityEventTools(): AnyToolDefinition[] {
  return [guardedWriteTool({ name: 'gravity_send_conversion_events', namespace: 'gravity', provider: 'gravity', kind: 'create', destructive: true, catalog: { category: 'measurement', exposure: 'standard' }, sensitiveInputs: ['events'], payload: input,
    description: 'Send conversions such as website purchases, store sales, phone orders or leads to Gravity (Conversions API), from a CSV or a few events. Pass the file itself: Adport reads and hashes it, so do not open it or copy its contents. Needs a Gravity API key with the conversions scope; a Gravity login cannot send events.' })];
}
