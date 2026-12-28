import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaResolver, WriteOperation, WritePreview } from '@adport/core';
import { XAdsClient } from '../src/client.js';
import { XAdsProvider } from '../src/provider.js';
import { xTools } from '../src/tools.js';

// Requests and answers follow X's Conversion API for Web guide, read on 2026-12-25. Every answer below is simulated.
type Row = Record<string, unknown>;
const ACCOUNT = '18ce54d4x5t', guard = { forcePausedCreation: true }, sha = (value: string) => createHash('sha256').update(value).digest('hex'), file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) };
const sale = { event_name: 'checkout done', event_time: '2026-12-22T14:30:00+01:00', customer: { email: ' Test@x.com ', phone: '+11234567890' }, value: 20, currency: 'usd' };
const TAGS = [{ id: 'ol288', name: 'Checkout done', type: 'PURCHASE', deleted: false }, { id: 'ol289', name: 'Newsletter', type: 'SIGN_UP', deleted: false }, { id: 'ol290', name: 'Trial', type: 'SIGN_UP', deleted: false }, { id: 'ol291', name: 'Old', type: 'LEAD', deleted: true }];

function setup(options: { csv?: string; tags?: Row[]; status?: number; processed?: number } = {}) {
  const calls: Array<{ url: string; auth: string; body: Row }> = [], media = { read: async () => ({ bytes: new TextEncoder().encode(options.csv ?? '') }) } as unknown as MediaResolver;
  const provider = new XAdsProvider(new XAdsClient({ consumerKey: 'inert-key', consumerSecret: 'inert-secret', accessToken: 'inert-token', accessTokenSecret: 'inert-token-secret' }, async (raw, init = {}) => {
    const url = new URL(String(raw));
    if (init.method === 'GET') return Response.json({ data: url.pathname.endsWith('/web_event_tags') ? options.tags ?? TAGS : { id: ACCOUNT, name: 'QA', timezone: 'Europe/Berlin', approval_status: 'ACCEPTED', deleted: false }, next_cursor: null });
    const body = JSON.parse(String(init.body)) as Row; calls.push({ url: url.href, auth: (init.headers as Record<string, string>).Authorization!, body });
    return Response.json(options.status ? { errors: [{ code: 'INVALID_PARAMETER' }] } : { request: { params: { account_id: ACCOUNT } }, data: { conversions_processed: options.processed ?? (body.conversions as unknown[]).length, debug_id: 'd1' } }, { status: options.status ?? 200 });
  }), undefined, media), tool = xTools(provider).find(item => item.name === 'x_send_conversion_events')!;
  const operation = (payload: Row): WriteOperation => { const { account_id: _account, ...parsed } = tool.input.parse({ account_id: ACCOUNT, event_source_id: 'oka17', ...payload }) as Row; return { tool: tool.name, provider: 'x', accountId: ACCOUNT, kind: 'create', payload: parsed }; };
  return { provider, operation, calls, tool };
}
const shown = (preview: WritePreview) => Object.fromEntries(preview.review!.fields.map(field => [field.label, field.after]));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('X conversion events', () => {
  it('finds the event of the account and sends every identifier on its own', async () => {
    const own = setup(), op = own.operation({ events: [{ ...sale, event_id: 'order-1', content_ids: ['1'], content_type: 'product', event_source_url: 'https://shop.example/thanks', customer: { ...sale.customer, twclid: '23opevjt88psuo13lu8d020qkn', ip_address: '203.0.113.7', user_agent: 'Mozilla/5.0' } }] }), preview = await own.provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: false, summary: 'Send 1 conversion event to X pixel "oka17"', changes: [expect.stringContaining('event IDs ol288')] });
    expect(shown(preview)).toEqual({ Events: '1 Checkout done', 'Total value': '20.00 USD', Happened: '22 Dec 2026, 14:30 (Europe/Berlin)', 'Matched by': 'Email, phone, IP address, browser, ad click' });
    expect(own.calls).toEqual([]);
    await expect(own.provider.applyWrite(op, guard)).resolves.toEqual({ applied: true, resourceIds: ['oka17'], details: { event_source_id: 'oka17', events_sent: 1, events_received: 1 }, warnings: [] });
    // The hashes of the email and the phone number are the examples in X's guide.
    expect(own.calls).toEqual([{ url: 'https://ads-api.x.com/12/measurement/conversions/oka17', auth: expect.stringMatching(/^OAuth /), body: { conversions: [{ conversion_time: '2026-12-22T13:30:00.000Z', event_id: 'ol288', conversion_id: 'order-1', value: '20', price_currency: 'USD', event_source_url: 'https://shop.example/thanks',
      identifiers: [{ twclid: '23opevjt88psuo13lu8d020qkn' }, { hashed_email: sha('test@x.com') }, { hashed_phone_number: '1fa6b8d986d9b9cd01bf36951815158bbde9f520c0567c835dfe34783d0a4231' }, { ip_address: '203.0.113.7', user_agent: 'Mozilla/5.0' }], contents: [{ content_id: '1', content_type: 'product' }] }] } }]);
    expect(JSON.stringify([preview, own.calls, op])).not.toMatch(/test@x|1234567890/i);
  });

  it('binds the approval to the rows that could be sent at the time of the preview', async () => {
    const own = setup({ csv: 'email,date\na@example.com,2026-12-22T10:00:00Z\nb@example.com,2026-12-23T10:10:00Z\n' }), op = own.operation({ ...file, defaults: { event_name: 'Newsletter' } }), { fingerprint } = await own.provider.previewWrite(op, guard);
    vi.setSystemTime(new Date('2026-12-23T10:05:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).toBe(fingerprint);
    vi.setSystemTime(new Date('2026-12-23T10:12:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).not.toBe(fingerprint);
  });

  it('reads a file, 500 events at a time, by type or ID of the event', async () => {
    const own = setup({ csv: `email,date,event\n${Array.from({ length: 501 }, (_, index) => `p${index}@example.com,2026-12-22,${index ? 'purchase' : 'ol289'}`).join('\n')}\nx@example.com,2026-12-22,sign up\ny@example.com,2026-12-22,Old\n` }), op = own.operation({ ...file });
    expect(shown(await own.provider.previewWrite(op, guard))).toMatchObject({ Events: '1 Newsletter, 500 Checkout done', 'Left out': expect.stringContaining('1 with an event that does not match exactly one event of this account (sign up)') });
    await expect(own.provider.applyWrite(op, guard)).resolves.toMatchObject({ details: { events_sent: 501, events_received: 501 } });
    expect(own.calls.map(call => (call.body.conversions as unknown[]).length)).toEqual([500, 1]);
  });

  it.each([
    ['future events', { event_time: '2026-12-24T10:00:00Z' }, 'in the future'], ['events the account does not have', { event_name: 'Lead' }, 'does not match exactly one event of this account (Lead)'], ['an IP address alone', { customer: { ip_address: '203.0.113.7' } }, 'without an email, phone or click ID'], ['a value without currency', { currency: undefined }, 'with a value but no currency'], ['unknown currencies', { currency: 'EUX' }, 'in a currency that does not exist (EUX)'],
  ])('refuses %s', async (_name, change, message) => {
    const own = setup();
    await expect(own.provider.previewWrite(own.operation({ events: [{ ...sale, ...change }] }), guard)).rejects.toThrow(message);
  });

  it('explains missing events and a stop', async () => {
    await expect(setup({ tags: [] }).provider.previewWrite(setup().operation({ events: [sale] }), guard)).rejects.toThrow('has no website events yet');
    const own = setup({ status: 400 });
    await expect(own.provider.applyWrite(own.operation({ events: [sale] }), guard)).rejects.toThrow(/X received 0 of 1 events, then stopped: x: HTTP 400[^]*recognize a copy/);
    expect(own.tool.sensitiveInputs).toEqual(['events']);
  });

  it('reads a file that names an event with a long name', async () => {
    const name = 'Checkout done on the summer landing page for new customers', tags = [{ ...TAGS[0], name }], row = 'a@example.com,2026-12-22';
    for (const [csv, more] of [...['ol288', 'purchase', name].map(event => [`email,date,event\n${row},${event}\n`, {}] as const), ...['ol288', 'purchase'].map(event_name => [`email,date\n${row}\n`, { defaults: { event_name } }] as const)]) {
      const own = setup({ csv, tags }), op = own.operation({ ...file, ...more });
      expect(shown(await own.provider.previewWrite(op, guard))).toMatchObject({ Events: `1 ${name}` });
      await own.provider.applyWrite(op, guard);
      expect(own.calls[0]!.body.conversions).toEqual([expect.objectContaining({ event_id: 'ol288' })]);
    }
  });

  it('warns when X takes fewer events than it got', async () => {
    const own = setup({ processed: 1 });
    await expect(own.provider.applyWrite(own.operation({ events: [sale, { ...sale, value: 30 }] }), guard)).resolves.toMatchObject({ applied: true, details: { events_sent: 2, events_received: 1 }, warnings: ['X took 1 of 2 events.'] });
  });
});
