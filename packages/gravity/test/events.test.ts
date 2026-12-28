import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaResolver, WriteOperation } from '@adport/core';
import { GravityClient } from '../src/client.js';
import { GravityProvider } from '../src/provider.js';
import { gravityTools } from '../src/tools.js';

// Requests and answers follow Gravity's page "Track conversions", read on 2026-12-25. Every answer below is simulated.
type Row = Record<string, unknown>;
const guard = { forcePausedCreation: true }, sha = (value: string) => createHash('sha256').update(value).digest('hex');
const sale = { event_name: 'order', event_time: '2026-12-22T14:30:00+01:00', customer: { email: ' Person@Example.com ' }, value: 49.9, currency: 'eur' };

function setup(options: { csv?: string; answers?: Array<{ status?: number; body: unknown }> } = {}) {
  const calls: Array<{ url: string; key: string; body: { data: Row[]; test_event_code?: string } }> = [], answers = [...options.answers ?? []];
  const client = new GravityClient({ apiKey: 'grv-secret' }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    if (init.method === 'GET') return Response.json({ advertiser_id: 'abc-123', name: 'Acme Corp' });
    const body = JSON.parse(String(init.body)) as { data: Row[] };
    calls.push({ url: String(raw), key: (init.headers as Record<string, string>)['x-api-key']!, body });
    const answer = answers.shift();
    return Response.json(answer?.body ?? { events_received: body.data.length, results: body.data.map(event => ({ event_id: event.event_id, status: 'accepted' })) }, { status: answer?.status ?? 200 });
  }) as typeof fetch), media = { read: async () => ({ bytes: new TextEncoder().encode(options.csv ?? '') }) } as unknown as MediaResolver;
  const provider = new GravityProvider(client, undefined, media), tool = gravityTools(provider).find(item => item.name === 'gravity_send_conversion_events')!;
  const operation = (payload: Row): WriteOperation => { const { account_id: _account, ...parsed } = tool.input.parse({ account_id: 'abc-123', ...payload }) as Row; return { tool: tool.name, provider: 'gravity', accountId: 'abc-123', kind: 'create', payload: parsed }; };
  return { provider, operation, calls };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('Gravity conversion events', () => {
  it('sends hashed people and the details of the sale', async () => {
    const own = setup(), op = own.operation({ event_source: 'website', events: [{ ...sale, event_id: 'order-1', order_id: 'A1', content_ids: ['sku-1'], event_source_url: 'https://shop.example/thanks', customer: { ...sale.customer, phone: '+49 30 123456', external_id: '7', grclid: 'click', visitor_id: 'visitor', ip_address: '203.0.113.7', user_agent: 'Mozilla/5.0' } }] }), preview = await own.provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: false, summary: 'Send 1 conversion event to Gravity account "Acme Corp"', review: { title: 'Send conversions' } });
    expect(own.calls).toEqual([]);
    await expect(own.provider.applyWrite(op, guard)).resolves.toEqual({ applied: true, resourceIds: ['abc-123'], details: { event_source: 'website', events_sent: 1, events_received: 1 }, warnings: [] });
    expect(own.calls).toEqual([{ url: 'https://api.trygravity.com/gateway/events', key: 'grv-secret', body: { data: [{ event_name: 'Purchase', event_time: Date.UTC(2026, 11, 22, 13, 30) / 1000, event_id: 'order-1', action_source: 'website', event_source_url: 'https://shop.example/thanks',
      user_data: { em: [sha('person@example.com')], ph: [sha('4930123456')], external_id: sha('7'), grclid: 'click', visitor_id: 'visitor', client_ip_address: '203.0.113.7', client_user_agent: 'Mozilla/5.0' },
      custom_data: { value: 49.9, currency: 'EUR', order_id: 'A1', contents: [{ id: 'sku-1' }] } }] } }]);
  });

  it('binds the approval to the rows that could be sent at the time of the preview', async () => {
    const own = setup({ csv: 'email,date\na@example.com,2026-12-22T10:00:00Z\nb@example.com,2026-12-23T10:10:00Z\n' }), op = own.operation({ event_source: 'website', media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64), defaults: { event_name: 'Lead' } }), { fingerprint } = await own.provider.previewWrite(op, guard);
    vi.setSystemTime(new Date('2026-12-23T10:05:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).toBe(fingerprint);
    vi.setSystemTime(new Date('2026-12-23T10:12:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).not.toBe(fingerprint);
  });

  it('can only test the events of a file', async () => {
    const own = setup({ csv: 'date,email,total\n2026-12-01,a@example.com,5.00\n2026-12-01,,5.00\n' }), op = own.operation({ event_source: 'physical_store', media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64), defaults: { event_name: 'Purchase', currency: 'EUR' }, test_event_code: 'TEST123' });
    expect((await own.provider.previewWrite(op, guard)).review).toMatchObject({ title: 'Test conversions', notices: ['Gravity only checks these events. It does not count them.', expect.stringContaining('Adport hashes')] });
    await expect(own.provider.applyWrite(op, guard)).resolves.toMatchObject({ details: { events_received: 1, test: true } });
    expect(own.calls[0]!.body).toMatchObject({ test_event_code: 'TEST123', data: [{ action_source: 'physical_store', event_id: expect.stringMatching(/^adport-/) }] });
  });

  it('says when phone numbers in a file may have no country code', async () => {
    const own = setup({ csv: 'phone,date\n491701234567,2026-12-22T10:00:00Z\n' }), op = own.operation({ event_source: 'physical_store', media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64), defaults: { event_name: 'Lead' } });
    expect((await own.provider.previewWrite(op, guard)).review!.notices).toContainEqual(expect.stringContaining('1 phone number has no + or 00 in front.'));
  });

  it('leaves out rows with an event ID that Gravity does not take', async () => {
    const own = setup({ csv: `event_id,email,date\n${'x'.repeat(128)},a@example.com,2026-12-22\n${'y'.repeat(129)},b@example.com,2026-12-22\n` }), op = own.operation({ event_source: 'website', media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64), defaults: { event_name: 'Lead' } });
    expect((await own.provider.previewWrite(op, guard)).review!.fields).toContainEqual({ label: 'Left out', after: '1 with an event ID longer than 128 characters' });
    await own.provider.applyWrite(op, guard);
    expect(own.calls.map(call => call.body.data.map(event => event.event_id))).toEqual([['x'.repeat(128)]]);
  });

  it('says which events Gravity refused', async () => {
    const events = [sale, { ...sale, event_id: 'b' }], own = setup({ answers: [{ body: { results: [{ status: 'accepted' }, { status: 'error', error: 'Bad value' }] } }] });
    await expect(own.provider.applyWrite(own.operation({ event_source: 'website', events }), guard)).resolves.toMatchObject({ details: { events_sent: 2, events_received: 1, events_refused: 1, reasons: ['Bad value'] }, warnings: ['Gravity took 1 of 2 events.'] });
    const none = setup({ answers: [{ body: { results: [{ status: 'error', error: 'Bad value' }] } }] });
    await expect(none.provider.applyWrite(none.operation({ event_source: 'website', events: [sale] }), guard)).rejects.toThrow('Gravity took none of the events. Bad value');
    const denied = setup({ answers: [{ status: 401, body: { detail: 'Invalid API key grv-secret' } }] });
    await expect(denied.provider.applyWrite(denied.operation({ event_source: 'website', events: [sale] }), guard)).rejects.toThrow('needs an API key with the conversions scope. Invalid API key [redacted]');
  });

  it.each([['future events', { event_time: '2026-12-24T10:00:00Z' }, 'in the future'], ['events of nobody', { customer: {} }, 'without an email, phone'], ['amounts without a currency', { currency: undefined }, 'with a value but no currency']])('refuses %s', async (_name, change, message) => {
    const own = setup();
    await expect(own.provider.previewWrite(own.operation({ event_source: 'website', events: [{ ...sale, ...change }] }), guard)).rejects.toThrow(message);
  });

  it('asks for an API key when Gravity is connected with a login', async () => {
    const own = setup(), { api } = own.provider, login = new GravityProvider({ get: api.get.bind(api), post: api.post.bind(api), patch: api.patch.bind(api) }, ['read', 'write']);
    await expect(login.previewWrite(own.operation({ event_source: 'website', events: [sale] }), guard)).rejects.toThrow('Connect Gravity with an API key');
  });
});
