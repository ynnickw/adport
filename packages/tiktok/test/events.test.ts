import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaResolver, WriteOperation, WritePreview } from '@adport/core';
import { TikTokClient } from '../src/client.js';
import { TikTokAdsProvider } from '../src/provider.js';
import { tiktokTools } from '../src/tools.js';

// Requests, limits, hashes and answers follow TikTok's Events API 2.0 reference, its setup guides for web, offline and CRM and the pages
// of the event set endpoints, read on 2026-12-23. TikTok has no dry run for events, so every answer to a write below is simulated.
type Row = Record<string, unknown>;
const account = '7111000000000000001', pixel = '700', store = '800', crm = '900', guard = { forcePausedCreation: true }, sha = (value: string) => createHash('sha256').update(value).digest('hex');
const file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) }, NOW = '2026-12-23T10:00:00Z';
const sale = { event_name: 'purchase', event_time: '2026-12-22T14:30:00+01:00', customer: { email: ' ALICE_abc@gmail.com ', phone: '(+1)2133734253' }, value: 49.9, currency: 'eur' };
const ALICE = '848a771458438fc2ec420560d769fb9b9b86851ee338ec56517baabd79d3bb4f', PHONE = '9f7ec22d72092cd3c0b58726ed9c2d91b92e51a3f29837508fb2948bb22dd2fd';

function setup(options: { csv?: string; answers?: Row[]; sets?: Record<string, Row>; zone?: Row; pixels?: Row[] } = {}) {
  const calls: Array<{ method: string; path: string; body: Row; query: Record<string, string> }> = [], answers = [...options.answers ?? []];
  const media = { read: async () => ({ bytes: new TextEncoder().encode(options.csv ?? '') }) } as unknown as MediaResolver;
  const provider = new TikTokAdsProvider(new TikTokClient({ accessToken: 'test' }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), path = url.pathname.replace('/open_api/v1.3/', '').replace(/\/$/, ''), body = typeof init.body === 'string' ? JSON.parse(init.body) as Row : {}, ok = (data: unknown) => Response.json({ code: 0, message: 'OK', request_id: 'r1', data });
    calls.push({ method: init.method!, path, body, query: Object.fromEntries(url.searchParams) });
    if (init.method !== 'GET') return Response.json(answers.shift() ?? { code: 0, message: 'OK', request_id: 'r1', data: path === 'event/track' ? {} : { event_set_id: '801' } });
    if (options.sets?.[path]) return Response.json(options.sets[path]);
    if (path === 'advertiser/info') return ok({ list: [{ timezone: 'Etc/GMT-1', display_timezone: 'Europe/Berlin', ...options.zone }] });
    if (path === 'pixel/list') return ok({ pixels: options.pixels ?? [{ pixel_id: pixel, pixel_name: 'Shop', pixel_code: 'C4ABC' }], page_info: { page: 1, page_size: 20, total_page: 1, total_number: 1 } });
    if (path === 'offline/get') return ok({ event_set_list: [{ advertiser_id: account, event_set_id: store, name: 'Stores', description: '', auto_tracking: true, create_time: '2026-04-15T00:23:38Z' }] });
    if (path === 'crm/list') return ok({ crm_event_sets: [{ event_set_id: crm, name: 'HubSpot', create_time: '2026-10-06T08:42:36Z' }] });
    throw new Error(`Unexpected call ${init.method} ${path}`);
  }) as typeof fetch), { appId: 'app', secret: 'secret' }, media), tools = tiktokTools(provider);
  const operation = (payload: Row, name = 'tiktok_send_conversion_events'): WriteOperation => { const { account_id: _account, ...parsed } = tools.find(item => item.name === name)!.input.parse({ account_id: account, ...payload }) as Row; return { tool: name, provider: 'tiktok', accountId: account, kind: 'create', payload: parsed }; };
  return { provider, tools, operation, calls, writes: () => calls.filter(call => call.method !== 'GET'), sent: () => calls.filter(call => call.path === 'event/track').flatMap(call => call.body.data as Row[]) };
}
const shown = (preview: WritePreview) => Object.fromEntries(preview.review!.fields.map(field => [field.label, field.after]));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) }); });
afterEach(() => { vi.useRealTimers(); });

describe('TikTok conversion events', () => {
  it('sends store sales from a file, hashed and with an ID that stays the same', async () => {
    const csv = 'Bestellnummer;Datum;E-Mail;Telefon;Betrag;Kundennummer\n1;22.12.2026;ALICE_abc@gmail.com;0170 1234567;"49,90";7\n2;1.12.2026;tom@example.com;;"1.234,50";8\n3;1.11.2026;old@example.com;;"5,00";9\n4;22.12.2026;;;"5,00";10\n5;12/11/2026;x@example.com;;"5,00";11\n6;22.12.2026;y@example.com;;1.234;12\n';
    const own = setup({ csv }), op = own.operation({ event_source: 'offline', event_source_id: store, ...file, defaults: { event_name: 'purchase', currency: 'eur' }, phone_country_code: '49' }), preview = await own.provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: false, summary: 'Send 2 conversion events to TikTok event set "Stores"' });
    expect(shown(preview)).toEqual({ Events: '2 Purchase', 'Total value': '1,284.40 EUR', Happened: '1 Dec 2026, 12:00 to 22 Dec 2026, 12:00 (Europe/Berlin)', Where: 'Store or phone', 'Matched by': 'Email, phone', 'Columns not used': 'Kundennummer',
      'Left out': '1 older than 28 days, which TikTok does not count, 1 without a usable email or phone number, 1 without a clear time, such as 2026-12-20 14:30, 1 with a value that is not clear, such as 1.234' });
    expect(preview.review!.notices).toEqual(['TikTok uses these events for reports and to optimize your ads. They cannot be taken back.', 'Adport hashes the data before it goes to TikTok. You need the right to use it for ads.', 'TikTok counts store sales only for ads that track this event set.']);
    expect(own.writes()).toEqual([]);
    await expect(own.provider.applyWrite(op, guard)).resolves.toEqual({ applied: true, resourceIds: [store], details: { event_source: 'offline', event_source_id: store, events_sent: 2, events_received: 2 } });
    expect(own.writes()).toEqual([{ method: 'POST', path: 'event/track', query: {}, body: { event_source: 'offline', event_source_id: store, data: [
      { event: 'Purchase', event_time: Date.UTC(2026, 11, 22, 11) / 1000, event_id: expect.stringMatching(/^adport-[a-f0-9]{32}$/), user: { email: ALICE, phone: sha('+491701234567') }, properties: { value: 49.9, currency: 'EUR', order_id: '1' } },
      { event: 'Purchase', event_time: Date.UTC(2026, 11, 1, 11) / 1000, event_id: expect.any(String), user: { email: sha('tom@example.com') }, properties: { value: 1234.5, currency: 'EUR', order_id: '2' } },
    ] } }]);
    expect(JSON.stringify([preview, own.writes()])).not.toMatch(/ALICE_abc|1234567/i);
    await own.provider.applyWrite(op, guard);
    const [first, , again] = own.sent();
    expect(again).toEqual(first);
    expect((await own.provider.previewWrite(op, { ...guard, applying: true })).changes).toEqual(preview.changes);
  });

  it('binds the approval to the rows that could be sent at the time of the preview', async () => {
    const own = setup({ csv: 'email,date\na@example.com,2026-12-22T10:00:00Z\nb@example.com,2026-12-23T10:10:00Z\n' }), op = own.operation({ event_source: 'offline', event_source_id: store, ...file, defaults: { event_name: 'Purchase' } }), { fingerprint } = await own.provider.previewWrite(op, guard);
    vi.setSystemTime(new Date('2026-12-23T10:05:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).toBe(fingerprint);
    vi.setSystemTime(new Date('2026-12-23T10:12:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).not.toBe(fingerprint);
  });

  it('sends website events to the code of the pixel with their browser data', async () => {
    const own = setup(), op = own.operation({ event_source: 'web', event_source_id: pixel, test_event_code: 'TEST1', limited_data_use: true, events: [
      { ...sale, event_id: 'order-1', event_source_url: 'https://shop.example/thanks', content_ids: ['sku-1'], content_type: 'product', customer: { ...sale.customer, external_id: 'user_123', ip_address: '203.0.113.7', user_agent: 'Mozilla/5.0', ttclid: 'E.C.P.x', ttp: 'cookie' } },
      { event_name: 'Quiz finished', event_time: '2026-12-10T10:00:00Z', event_source_url: 'https://shop.example/quiz', customer: { ip_address: '203.0.113.8', user_agent: 'Mozilla/5.0' } },
    ] }), preview = await own.provider.previewWrite(op, guard);
    expect(shown(preview)).toMatchObject({ Events: '1 Purchase, 1 Quiz finished', Where: 'Website', 'Matched by': 'Email, phone, customer ID, IP address, browser, ad click, browser ID', 'Limited Data Use': 'On', 'Test code': 'TEST1' });
    expect(preview.review!.notices).toEqual(expect.arrayContaining(['Adport hashes the data before it goes to TikTok, except: IP address, browser, ad click, browser ID. You need the right to use it for ads.', '1 of these events is older than 7 days. TikTok counts it only if your attribution window is long enough.', 'Events without an event ID count twice if your pixel reported them too.']));
    await own.provider.applyWrite(op, guard);
    expect(own.writes()[0]!.body).toMatchObject({ event_source: 'web', event_source_id: 'C4ABC', test_event_code: 'TEST1' });
    expect(own.sent()[0]).toEqual({ event: 'Purchase', event_time: Date.UTC(2026, 11, 22, 13, 30) / 1000, event_id: 'order-1', limited_data_use: true, page: { url: 'https://shop.example/thanks' }, properties: { value: 49.9, currency: 'EUR', content_ids: ['sku-1'], content_type: 'product' },
      user: { email: ALICE, phone: PHONE, external_id: '80fba0ae1c48e3978e43e4efc365e14e12ea0c830ba8ba5b9a2dafc7e3f2ab8b', ttclid: 'E.C.P.x', ttp: 'cookie', ip: '203.0.113.7', user_agent: 'Mozilla/5.0' } });
    expect(own.sent()[1]).toMatchObject({ event: 'Quiz finished', user: { ip: '203.0.113.8', user_agent: 'Mozilla/5.0' } });
  });

  it('sends what became of leads with the lead ID from TikTok', async () => {
    const own = setup({ csv: 'lead_id,event,date\n7123456789012345678,Qualified,2026-12-22 14:30\n7.12346E+18,Qualified,2026-12-22 14:30\n' }), op = own.operation({ event_source: 'crm', event_source_id: crm, ...file });
    expect(shown(await own.provider.previewWrite(op, guard))).toMatchObject({ Events: '1 Qualified', 'Matched by': 'Lead ID', 'Left out': '1 without the lead ID from TikTok' });
    await own.provider.applyWrite(op, guard);
    expect(own.sent()).toEqual([{ event: 'Qualified', event_time: Date.UTC(2026, 11, 22, 13, 30) / 1000, event_id: expect.any(String), lead: { lead_id: '7123456789012345678' } }]);
    expect(own.calls.find(call => call.path === 'crm/list')!.query).toEqual({ advertiser_id: account, event_set_ids: `["${crm}"]` });
  });

  it('sends 1,000 events at a time and names the event that TikTok refuses', async () => {
    const csv = `email,date,order id\n${Array.from({ length: 1002 }, (_, index) => `p${index}@example.com,2026-12-22,A${index}`).join('\n')}`, payload = { event_source: 'offline', event_source_id: store, ...file, defaults: { event_name: 'Lead' } };
    const own = setup({ csv });
    await own.provider.applyWrite(own.operation(payload), guard);
    expect(own.writes().map(call => (call.body.data as unknown[]).length)).toEqual([1000, 2]);
    const failing = setup({ csv, answers: [{ code: 0, message: 'OK', data: {} }, { code: 40002, message: 'data.1.user.email: Invalid value', request_id: 'r2' }] });
    await expect(failing.provider.applyWrite(failing.operation(payload), guard)).rejects.toThrow(/TikTok received 1,000 of 1,002 events, then stopped:[^]*about the Lead of 22 Dec 2026, 12:00, order A1001\.[^]*within 48 hours/);
  });

  it.each([
    ['old store sales', 'offline', { event_time: '2026-11-20T10:00:00Z' }, 'Event 1 (Purchase) is older than 28 days'], ['future events', 'offline', { event_time: '2026-12-24T10:00:00Z' }, 'is in the future'], ['own event names for stores', 'offline', { event_name: 'Walk in' }, 'an event name TikTok does not know'],
    ['data TikTok does not read for stores', 'offline', { customer: { email: 'a@example.com', external_id: '7' } }, 'has external_id, which TikTok does not take for offline events'], ['a currency TikTok does not take', 'offline', { currency: 'ISK', value: 1, customer: { email: 'a@example.com' } }, undefined], ['other currencies', 'offline', { currency: 'BGN' }, 'in a currency TikTok does not take (BGN)'],
    ['a value without currency', 'offline', { currency: undefined }, 'with a value but no currency'], ['website events without a page', 'web', {}, 'without event_source_url'], ['a browser without an address', 'web', { event_source_url: 'https://shop.example', customer: { user_agent: 'Mozilla/5.0' } }, 'without an email, phone, click ID'], ['leads without an ID', 'crm', {}, 'without the lead ID'],
  ])('checks %s', async (_name, source, change, message) => {
    const own = setup(), preview = own.provider.previewWrite(own.operation({ event_source: source, event_source_id: { web: pixel, offline: store, crm }[source], events: [{ ...sale, ...change }] }), guard);
    if (message) await expect(preview).rejects.toThrow(message); else await expect(preview).resolves.toBeDefined();
  });

  it('refuses settings and columns that do not fit the source', async () => {
    const own = setup({ csv: 'email,date\na@example.com,2026-12-22\n' });
    expect(() => own.operation({ event_source: 'offline', event_source_id: store, events: [sale], limited_data_use: true })).toThrow('Limited Data Use is only for web');
    expect(() => own.operation({ event_source: 'offline', event_source_id: store, events: [sale], ...file })).toThrow('Pass one of media_id, file_path or events');
    await expect(own.provider.previewWrite(own.operation({ event_source: 'offline', event_source_id: store, ...file, defaults: { event_name: 'Lead' }, columns: { ttclid: 'click' } }), guard)).rejects.toThrow('TikTok does not take ttclid for offline events');
    const web = own.operation({ event_source: 'web', event_source_id: pixel, limited_data_use: true, events: [{ ...sale, event_source_url: 'https://shop.example' }] });
    await expect(own.provider.previewWrite(web, guard)).rejects.toThrow('without an IP address, which Limited Data Use needs');
  });

  it('refuses sources that are not in this account and warns about purchases without a value', async () => {
    const own = setup(), preview = (event_source: string, event_source_id: string, change: Row = {}) => own.provider.previewWrite(own.operation({ event_source, event_source_id, events: [{ ...sale, ...change }] }), guard);
    await expect(preview('offline', '801')).rejects.toThrow('no offline event set with this ID');
    await expect(preview('crm', store)).rejects.toThrow('no CRM event set with this ID');
    expect((await preview('offline', store, { value: undefined })).review!.notices).toContain('1 purchase has no value, so it is missing in the return on ad spend.');
    await expect(setup({ pixels: [{ pixel_id: pixel, pixel_name: 'Shop' }] }).provider.previewWrite(own.operation({ event_source: 'web', event_source_id: pixel, events: [{ ...sale, event_source_url: 'https://shop.example' }] }), guard)).rejects.toThrow('did not return the code of this pixel');
  });

  it('reads times in the time zone of the account, whatever name TikTok gives it', async () => {
    const csv = 'email,date\na@example.com,2026-12-22 14:30\n', happened = async (zone: Row) => { const own = setup({ csv, zone }); return shown(await own.provider.previewWrite(own.operation({ event_source: 'offline', event_source_id: store, ...file, defaults: { event_name: 'Lead' } }), guard)).Happened; };
    await expect(happened({ display_timezone: undefined })).resolves.toBe('22 Dec 2026, 14:30 (Etc/GMT-1)');
    await expect(happened({ display_timezone: 'Mars', timezone: undefined })).resolves.toBe('22 Dec 2026, 14:30 (UTC)');
  });

  it('explains a missing permission', async () => {
    const own = setup({ answers: [{ code: 40001, message: 'No permission', request_id: 'r3' }] });
    await expect(own.provider.applyWrite(own.operation({ event_source: 'offline', event_source_id: store, events: [sale] }), guard)).rejects.toThrow(/TikTok received 0 of 1 events[^]*Report Conversion Event/);
  });

  it('hides plain customer data from approval cards and stored requests', () => {
    const own = setup();
    expect(own.tools.find(item => item.name === 'tiktok_send_conversion_events')!.sensitiveInputs).toEqual(['events']);
    expect(JSON.stringify(own.operation({ event_source: 'offline', event_source_id: store, events: [sale] }).payload)).not.toMatch(/alice_|2133734253/i);
  });
});

describe('TikTok event sets', () => {
  const denied = { code: 40001, message: 'No permission', request_id: 'r4' };
  it('lists both kinds, also when TikTok allows only one', async () => {
    const own = setup(), result = await own.provider.events.sets(account), stores = { event_set_id: store, name: 'Stores', event_source: 'offline', auto_tracking: true, created_at: '2026-04-15T00:23:38Z' };
    expect(result).toEqual({ event_sets: [stores, { event_set_id: crm, name: 'HubSpot', event_source: 'crm', created_at: '2026-10-06T08:42:36Z' }] });
    expect(own.tools.find(item => item.name === 'tiktok_event_sets')!.output!.parse(result)).toEqual(result);
    await expect(setup({ sets: { 'crm/list': denied } }).provider.events.sets(account)).resolves.toMatchObject({ event_sets: [stores], not_available: [{ event_source: 'crm', reason: expect.stringContaining('was denied') }] });
    await expect(setup({ sets: { 'crm/list': denied, 'offline/get': denied } }).provider.events.sets(account)).rejects.toThrow('Access to conversion events was denied');
    await expect(setup({ sets: { 'crm/list': { code: 0, data: {} }, 'offline/get': { code: 0, data: { event_set_list: [] } } } }).provider.events.sets(account)).resolves.toMatchObject({ event_sets: [], note: expect.stringContaining('no event sets yet') });
    await expect(setup({ sets: { 'offline/get': { code: 0, data: { event_set_list: [{ event_set_id: '1', name: 'x', advertiser_id: '5' }] } }, 'crm/list': denied } }).provider.events.sets(account)).rejects.toThrow('cannot read');
  });

  it('creates one after approval', async () => {
    const own = setup(), op = own.operation({ event_source: 'offline', name: ' Stores Berlin ', description: 'Tills' }, 'tiktok_create_event_set'), preview = await own.provider.previewWrite(op, guard);
    expect(shown(preview)).toEqual({ For: 'Store or phone', Description: 'Tills', 'New campaigns': 'Track this event set' });
    expect(own.calls).toEqual([]);
    await expect(own.provider.applyWrite(op, guard)).resolves.toMatchObject({ resourceIds: ['801'], details: { event_set_id: '801', event_source: 'offline' } });
    await own.provider.applyWrite(own.operation({ event_source: 'crm', name: 'HubSpot 2' }, 'tiktok_create_event_set'), guard);
    expect(own.writes().map(({ path, body }) => ({ path, body }))).toEqual([{ path: 'offline/create', body: { advertiser_id: account, name: 'Stores Berlin', description: 'Tills', auto_tracking: true } }, { path: 'crm/create', body: { advertiser_id: account, name: 'HubSpot 2' } }]);
    expect(() => own.operation({ event_source: 'crm', name: 'x', auto_tracking: true }, 'tiktok_create_event_set')).toThrow('only for offline');
    const odd = setup({ answers: [{ code: 0, message: 'OK', data: {} }] });
    await expect(odd.provider.applyWrite(op, guard)).rejects.toThrow('did not return the ID');
  });
});
