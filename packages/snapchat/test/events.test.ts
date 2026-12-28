import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaResolver, WriteOperation, WritePreview } from '@adport/core';
import { SnapchatAdsClient, SNAPCHAT_TOKEN_URL } from '../src/client.js';
import { SnapchatAdsProvider } from '../src/provider.js';
import { snapchatTools } from '../src/tools.js';

// Requests, limits and answers follow Snapchat's Conversions API pages, read on 2026-12-25. Every answer below is simulated.
type Row = Record<string, unknown>;
const guard = { forcePausedCreation: true }, sha = (value: string) => createHash('sha256').update(value).digest('hex'), file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) };
const sale = { event_name: 'Purchase', event_time: '2026-12-22T14:30:00+01:00', customer: { email: ' Person@Example.com ', phone: '+44 844 412 4653' }, value: 49.9, currency: 'eur', event_source_url: 'https://shop.example/thanks' }, target = { event_source_id: 'pixel-1', event_source: 'web' };

function setup(options: { csv?: string; answers?: Array<{ status: number; body: unknown }> } = {}) {
  const calls: Array<{ url: string; auth?: string; body: Row }> = [], answers = [...options.answers ?? []], list = (plural: string, singular: string, row: Row) => Response.json({ request_status: 'SUCCESS', [plural]: [{ sub_request_status: 'SUCCESS', [singular]: row }], paging: {} });
  const media = { read: async () => ({ bytes: new TextEncoder().encode(options.csv ?? '') }) } as unknown as MediaResolver;
  const provider = new SnapchatAdsProvider(new SnapchatAdsClient({ clientId: 'client', clientSecret: 'secret', refreshToken: 'refresh' }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = String(raw);
    if (url === SNAPCHAT_TOKEN_URL) return Response.json({ access_token: 'access', expires_in: 3600 });
    if (url.includes('/pixels')) return list('pixels', 'pixel', { id: 'pixel-1', name: 'Shop' });
    if (init.method === 'GET') return list('adaccounts', 'adaccount', { id: 'account-1', name: 'Test', currency: 'EUR', timezone: 'Europe/Berlin', status: 'ACTIVE' });
    calls.push({ url, auth: (init.headers as Record<string, string>).authorization, body: JSON.parse(String(init.body)) as Row });
    const answer = answers.shift();
    return Response.json(answer?.body ?? { status: 'VALID', reason: 'Events have been processed successfully.' }, { status: answer?.status ?? 200 });
  }) as typeof fetch), media), tool = snapchatTools(provider).find(item => item.name === 'snapchat_send_conversion_events')!;
  const operation = (payload: Row): WriteOperation => { const { account_id: _account, ...parsed } = tool.input.parse({ account_id: 'account-1', ...payload }) as Row; return { tool: tool.name, provider: 'snapchat', accountId: 'account-1', kind: 'create', payload: parsed }; };
  return { provider, operation, calls, tool };
}
const shown = (preview: WritePreview) => Object.fromEntries(preview.review!.fields.map(field => [field.label, field.after]));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('Snapchat conversion events', () => {
  it('sends website events with hashed people and browser data', async () => {
    const own = setup(), op = own.operation({ ...target, events: [{ ...sale, event_id: 'order-1', order_id: 'A1', content_ids: ['sku-1'], content_type: 'product', customer: { ...sale.customer, external_id: '7', ip_address: '203.0.113.7', user_agent: 'Mozilla/5.0', sc_click_id: 'click', sc_cookie1: 'cookie' } }] }), preview = await own.provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: false, summary: 'Send 1 conversion event to Snapchat pixel "Shop"', review: { title: 'Send conversions' } });
    expect(shown(preview)).toEqual({ Events: '1 PURCHASE', 'Total value': '49.90 EUR', Happened: '22 Dec 2026, 14:30 (Europe/Berlin)', Where: 'Website', 'Matched by': 'Email, phone, customer ID, IP address, browser, ad click, browser ID' });
    expect(own.calls).toEqual([]);
    await expect(own.provider.applyWrite(op, guard)).resolves.toEqual({ applied: true, resourceIds: ['pixel-1'], details: { event_source: 'web', event_source_id: 'pixel-1', events_sent: 1 } });
    // The hashes of the email and the phone number are the examples in Snapchat's parameter list.
    expect(own.calls).toEqual([{ url: 'https://tr.snapchat.com/v3/pixel-1/events?access_token=access', auth: undefined, body: { data: [{ event_name: 'PURCHASE', event_time: Date.UTC(2026, 11, 22, 13, 30), event_id: 'order-1', action_source: 'WEB', event_source_url: 'https://shop.example/thanks',
      user_data: { em: ['542d240129883c019e106e3b1b2d3f3cb3537c43c425364de8e951d5a3083345'], ph: ['dc008fda46e2e64002cf2f82a4906236282d431c4f75e5b60bfe79fc48546383'], external_id: sha('7'), sc_click_id: 'click', sc_cookie1: 'cookie', client_ip_address: '203.0.113.7', client_user_agent: 'Mozilla/5.0' },
      custom_data: { value: 49.9, currency: 'EUR', order_id: 'A1', content_ids: ['sku-1'], content_type: 'product' } }] } }]);
    expect(JSON.stringify([preview, own.calls, op])).not.toMatch(/person@|4124653/i);
  });

  it('binds the approval to the rows that could be sent at the time of the preview', async () => {
    const own = setup({ csv: 'email,date\na@example.com,2026-12-22T10:00:00Z\nb@example.com,2026-12-23T10:10:00Z\n' }), op = own.operation({ ...target, event_source: 'offline', ...file, defaults: { event_name: 'sign up' } }), { fingerprint } = await own.provider.previewWrite(op, guard);
    vi.setSystemTime(new Date('2026-12-23T10:05:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).toBe(fingerprint);
    vi.setSystemTime(new Date('2026-12-23T10:12:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).not.toBe(fingerprint);
  });

  it('reads store sales from a file and can only test them', async () => {
    const own = setup({ csv: 'order id,date,email,total\n1,2026-12-01,a@example.com,5.00\n2,2026-11-01,b@example.com,5.00\n3,2026-12-01,,5.00\n4,2026-12-01,c@example.com,\n' }), op = own.operation({ event_source_id: 'pixel-1', event_source: 'offline', ...file, defaults: { event_name: 'purchase', currency: 'EUR' }, test_event_code: 'try-1' }), preview = await own.provider.previewWrite(op, guard);
    expect(shown(preview)).toMatchObject({ Events: '1 PURCHASE', Where: 'Store, phone or email', 'Test code': 'try-1', 'Left out': '1 older than 28 days, which Snapchat does not count, 1 without a usable email or phone number, 1 without a value and currency, which Snapchat needs for purchases' });
    expect(preview.review).toMatchObject({ title: 'Test conversions', notices: ['Snapchat only checks these events. It does not count them.', expect.stringContaining('Adport hashes')] });
    await expect(own.provider.applyWrite(op, guard)).resolves.toMatchObject({ details: { events_sent: 1, test: true } });
    expect(own.calls[0]!.body).toMatchObject({ test_event_code: 'try-1', data: [{ action_source: 'OFFLINE', event_id: expect.stringMatching(/^adport-/) }] });
  });

  it('sends 2,000 events at a time and passes on what Snapchat says', async () => {
    const csv = `email,date,order id\n,2026-12-20,A0\n${Array.from({ length: 2001 }, (_, index) => `p${index}@example.com,${index < 2000 ? '2026-12-22' : '2026-12-21T09:30:00Z'},A${index + 1}`).join('\n')}`, invalid = { status: 'INVALID', reason: 'At least one of the events is invalid.', event_logs: [{ event: 1, status: 'INVALID', errors: { codes: ['517'], error_msgs: ['Bad time access'] } }] };
    const own = setup({ csv, answers: [{ status: 200, body: { status: 'VALID' } }, { status: 400, body: invalid }] });
    await expect(own.provider.applyWrite(own.operation({ event_source_id: 'pixel-1', event_source: 'offline', ...file, defaults: { event_name: 'SIGN_UP' } }), guard)).rejects.toThrow('Snapchat received 2,000 of 2,001 events, then stopped: snapchat: HTTP 400. At least one of the events is invalid. The SIGN_UP of 21 Dec 2026, 10:30, order A2001: Bad time [redacted]');
    expect(own.calls.map(call => (call.body.data as unknown[]).length)).toEqual([2000, 1]);
    const denied = setup({ answers: [{ status: 401, body: { status: 'INVALID', reason: 'Invalid access token' } }] });
    await expect(denied.provider.applyWrite(denied.operation({ ...target, events: [sale] }), guard)).rejects.toThrow('HTTP 401. Connect Snapchat again in Adport to allow sending conversions, with a login that can use this pixel. Invalid [redacted] token');
  });

  it.each([
    ['old website events', { event_time: '2026-12-10T10:00:00Z' }, 'Event 1 (PURCHASE) is older than 7 days'], ['future events', { event_time: '2026-12-24T10:00:00Z' }, 'in the future'], ['own event names', { event_name: 'Quiz' }, 'use CUSTOM_EVENT_1'], ['purchases without a value', { value: undefined }, 'without a value and currency'],
    ['website events without a page', { event_source_url: undefined }, 'without event_source_url'], ['a click ID alone', { customer: { sc_click_id: 'x' } }, 'without an email or phone'], ['other currencies', { currency: 'BOB' }, 'a currency Snapchat does not take (BOB)'],
  ])('refuses %s', async (_name, change, message) => {
    const own = setup();
    await expect(own.provider.previewWrite(own.operation({ ...target, events: [{ ...sale, ...change }] }), guard)).rejects.toThrow(message);
  });

  it('needs a pixel of this account', async () => {
    const own = setup();
    await expect(own.provider.previewWrite(own.operation({ ...target, event_source_id: 'pixel-2', events: [sale] }), guard)).rejects.toThrow('no pixel with this ID');
    expect(own.tool.sensitiveInputs).toEqual(['events']);
  });
});
