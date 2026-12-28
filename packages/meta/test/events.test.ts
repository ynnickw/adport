import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaResolver, WriteOperation, WritePreview } from '@adport/core';
import { MetaGraphClient } from '../src/client.js';
import { MetaAdsProvider } from '../src/provider.js';
import { metaTools } from '../src/tools.js';

// Requests, limits and answers follow Meta's Conversions API guides, its server event and customer information parameters and the
// Dataset Quality API, read on 2026-12-23. Events have no dry run, so every answer to a write below is simulated.
type Row = Record<string, unknown>;
const account = '1234', guard = { forcePausedCreation: true }, sha = (value: string) => createHash('sha256').update(value).digest('hex');
const file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) }, NOW = '2026-12-23T10:00:00Z';
const sale = { event_name: 'Purchase', event_time: '2026-12-22T14:30:00+01:00', action_source: 'physical_store', customer: { email: 'mary@example.com' }, value: 49.9, currency: 'eur' };

function setup(options: { csv?: string; pixel?: Row; answers?: Row[]; quality?: (fields: string) => Response } = {}) {
  const calls: Array<{ method: string; path: string; body: Record<string, string>; raw: string }> = [], answers = [...options.answers ?? []];
  const media = { read: async () => ({ bytes: new TextEncoder().encode(options.csv ?? '') }) } as unknown as MediaResolver;
  const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), path = url.pathname.replace('/v26.0/', ''), body = Object.fromEntries(new URLSearchParams(String(init.body ?? '')));
    calls.push({ method: init.method!, path, body, raw: String(raw) });
    if (init.method !== 'GET') { const next = answers.shift() ?? { events_received: (JSON.parse(body.data!) as unknown[]).length, messages: [], fbtrace_id: 'x' }; return Response.json(next, { status: next.error ? 400 : 200 }); }
    if (path === `act_${account}`) return Response.json({ timezone_name: 'Europe/Berlin' });
    if (path === `act_${account}/adspixels`) return Response.json({ data: [{ id: '700', name: 'Shop', is_consolidated_container: true, ...options.pixel }] });
    if (path === 'dataset_quality') return options.quality?.(url.searchParams.get('fields')!) ?? Response.json({});
    throw new Error(`Unexpected call ${init.method} ${path}`);
  }) as typeof fetch), undefined, media), tools = metaTools(provider), tool = tools.find(item => item.name === 'meta_send_conversion_events')!;
  const operation = (payload: Row): WriteOperation => { const { account_id: _account, ...parsed } = tool.input.parse({ account_id: account, pixel_id: '700', ...payload }) as Row; return { tool: tool.name, provider: 'meta', accountId: account, kind: 'create', payload: parsed }; };
  return { provider, tool, tools, operation, calls, writes: () => calls.filter(call => call.method !== 'GET'), sent: () => calls.filter(call => call.method !== 'GET').flatMap(call => JSON.parse(call.body.data!) as Row[]) };
}
const shown = (preview: WritePreview) => Object.fromEntries(preview.review!.fields.map(field => [field.label, field.after]));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) }); });
afterEach(() => { vi.useRealTimers(); });

describe('Meta conversion events', () => {
  it('sends store sales from a file, hashed and with an ID that stays the same', async () => {
    const csv = 'Bestellnummer;Datum;E-Mail;Telefon;Betrag;Filiale\n1;22.12.2026;mary@example.com;0170 1234567;"49,90";A\n2;23.12.2026;tom@example.com;;"1.234,50";A\n3;1.9.2026;old@example.com;;"5,00";B\n4;22.12.2026;;;"5,00";B\n5;12/11/2026;x@example.com;;"5,00";B\n6;22.12.2026;y@example.com;;1.234;B\n';
    const own = setup({ csv }), op = own.operation({ ...file, defaults: { event_name: 'purchase', action_source: 'physical_store', currency: 'eur' }, phone_country_code: '49' }), preview = await own.provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: false, summary: 'Send 2 conversion events to Meta pixel "Shop"' });
    expect(shown(preview)).toEqual({ Events: '2 Purchase', 'Total value': '1,284.40 EUR', Happened: '22 Dec 2026, 12:00 to 23 Dec 2026, 00:00 (Europe/Berlin)', Where: 'Store', 'Matched by': 'Email, phone', 'Columns not used': 'Filiale',
      'Left out': '1 older than 62 days, 1 without an email, phone or other data to match a person, 1 without a clear time, such as 2026-12-20 14:30, 1 with a value that is not clear, such as 1.234' });
    expect(preview.review!.notices).toEqual(['Meta uses these events for reports and to optimize your ads. They cannot be taken back.', 'Adport hashes the data before it goes to Meta. You need the right to use it for ads.']);
    expect(own.writes()).toEqual([]);
    await own.provider.applyWrite(op, guard);
    expect(own.sent()).toEqual([
      { event_name: 'Purchase', event_time: Date.UTC(2026, 11, 22, 11) / 1000, event_id: expect.stringMatching(/^adport-[a-f0-9]{32}$/), action_source: 'physical_store', user_data: { em: [sha('mary@example.com')], ph: [sha('491701234567')] }, custom_data: { value: 49.9, currency: 'EUR', order_id: '1' } },
      { event_name: 'Purchase', event_time: Date.UTC(2026, 11, 22, 23) / 1000, event_id: expect.any(String), action_source: 'physical_store', user_data: { em: [sha('tom@example.com')] }, custom_data: { value: 1234.5, currency: 'EUR', order_id: '2' } },
    ]);
    expect(JSON.stringify([preview, own.writes()])).not.toMatch(/mary@|1234567/);
    // After noon, today's sale moves to noon. It is still the same event.
    vi.setSystemTime(new Date('2026-12-23T15:00:00Z'));
    expect((await own.provider.previewWrite(op, { ...guard, applying: true })).changes).toEqual(preview.changes);
    await own.provider.applyWrite(op, guard);
    const [, first, , second] = own.sent();
    expect(second).toEqual({ ...first, event_time: Date.UTC(2026, 11, 23, 11) / 1000 });
  });

  it('binds the approval to the rows that could be sent at the time of the preview', async () => {
    const own = setup({ csv: 'email,date\na@example.com,2026-12-22T10:00:00Z\nb@example.com,2026-12-23T10:10:00Z\n' }), op = own.operation({ ...file, defaults: { event_name: 'Lead', action_source: 'phone_call' } }), { fingerprint } = await own.provider.previewWrite(op, guard);
    vi.setSystemTime(new Date('2026-12-23T10:05:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).toBe(fingerprint);
    vi.setSystemTime(new Date('2026-12-23T10:12:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).not.toBe(fingerprint);
  });

  it('says when phone numbers in a file may have no country code', async () => {
    const own = setup({ csv: 'phone,date\n491701234567,2026-12-22T10:00:00Z\n' }), op = own.operation({ ...file, defaults: { event_name: 'Lead', action_source: 'phone_call' } });
    expect((await own.provider.previewWrite(op, guard)).review!.notices).toContainEqual(expect.stringContaining('1 phone number has no + or 00 in front.'));
  });

  it('numbers equal rows instead of losing them', async () => {
    const own = setup({ csv: 'email,date,value\nmary@example.com,2026-12-22,5\nmary@example.com,2026-12-22,5\n' });
    await own.provider.applyWrite(own.operation({ ...file, defaults: { event_name: 'Purchase', action_source: 'phone_call', currency: 'EUR' } }), guard);
    const [first, second] = own.sent();
    expect(second!.event_id).toBe(`${String(first!.event_id)}-2`);
  });

  it.each([['website', undefined, true], ['website', 'order-1', false], ['physical_store', undefined, false]])('warns about counting twice only for website events without an ID: %s, %s', async (action_source, event_id, warned) => {
    const own = setup(), event = { ...sale, action_source, ...(event_id ? { event_id } : {}), event_source_url: 'https://shop.example/thanks', customer: { email: 'mary@example.com', user_agent: 'Mozilla/5.0' } };
    const { notices } = (await own.provider.previewWrite(own.operation({ events: [event] }), guard)).review!;
    expect(notices.includes('Website events without an event ID may count twice if your pixel reported them too.')).toBe(warned);
  });

  it('sends a website event with its browser data and exact lead ID', async () => {
    const own = setup(), op = own.operation({ test_event_code: 'TEST1', limited_data_use: true, events: [{ ...sale, action_source: 'website', event_id: 'order-1', event_source_url: 'https://shop.example/thanks', content_ids: ['sku-1'], content_type: 'product', customer: { email: 'mary@example.com', ip_address: '203.0.113.7', user_agent: 'Mozilla/5.0', fbc: 'fb.1.1766400000000.AbC', lead_id: '12345678901234567890' } }] });
    const preview = await own.provider.previewWrite(op, guard);
    expect(shown(preview)).toEqual({ Events: '1 Purchase', 'Total value': '49.90 EUR', Happened: '22 Dec 2026, 14:30 (Europe/Berlin)', Where: 'Website', 'Matched by': 'Email, IP address, browser, ad click, lead ID', 'Limited Data Use': 'On', 'Test code': 'TEST1' });
    expect(preview.review!.notices).toEqual(expect.arrayContaining(['Adport hashes the data before it goes to Meta, except: IP address, browser, ad click, lead ID. You need the right to use it for ads.', 'Meta counts events with a test code like all others.']));
    await expect(own.provider.applyWrite(op, guard)).resolves.toMatchObject({ resourceIds: ['700'], details: { pixel_id: '700', events_sent: 1, events_received: 1 } });
    expect(own.writes()[0]).toMatchObject({ path: '700/events', body: { test_event_code: 'TEST1' } });
    expect(own.writes()[0]!.body.data).toContain('"lead_id":12345678901234567890}');
    expect(own.sent()[0]).toMatchObject({ event_id: 'order-1', event_source_url: 'https://shop.example/thanks', user_data: { em: [sha('mary@example.com')], client_ip_address: '203.0.113.7', client_user_agent: 'Mozilla/5.0', fbc: 'fb.1.1766400000000.AbC' }, custom_data: { value: 49.9, currency: 'EUR', content_ids: ['sku-1'], content_type: 'product' }, data_processing_options: ['LDU'], data_processing_options_country: 0, data_processing_options_state: 0 });
  });

  it('turns click IDs of a file into the form Meta reads', async () => {
    const own = setup({ csv: 'fbclid,event_time,event_name\nIwAR-1_x,2026-12-22 14:30,Lead\n' });
    await own.provider.applyWrite(own.operation({ ...file, defaults: { action_source: 'system_generated' } }), guard);
    expect(own.sent()[0]).toMatchObject({ event_name: 'Lead', user_data: { fbc: `fb.1.${Date.UTC(2026, 11, 22, 13, 30)}.IwAR-1_x` } });
    expect(own.sent()[0]).not.toHaveProperty('custom_data');
  });

  it('warns when Meta takes fewer events than it got', async () => {
    const own = setup({ answers: [{ events_received: 1, messages: ['Check the time zone'] }] });
    await expect(own.provider.applyWrite(own.operation({ events: [sale, { ...sale, value: 30 }] }), guard)).resolves.toMatchObject({ warnings: ['Meta took 1 of 2 events.', 'Check the time zone'] });
  });

  it('sends 1,000 events at a time and says how far it came', async () => {
    const csv = `email,date\n${Array.from({ length: 2001 }, (_, index) => `p${index}@example.com,2026-12-22`).join('\n')}`, defaults = { event_name: 'Lead', action_source: 'email' };
    const own = setup({ csv });
    await expect(own.provider.applyWrite(own.operation({ ...file, defaults }), guard)).resolves.toMatchObject({ details: { events_sent: 2001, events_received: 2001 } });
    expect(own.writes().map(call => (JSON.parse(call.body.data!) as unknown[]).length)).toEqual([1000, 1000, 1]);
    const failing = setup({ csv, answers: [{ events_received: 1000 }, { error: { message: 'Invalid parameter', code: 100, type: 'OAuthException' } }] });
    await expect(failing.provider.applyWrite(failing.operation({ ...file, defaults }), guard)).rejects.toThrow(/Meta received 1,000 of 2,001 events, then stopped:[^]*within 48 hours/);
    expect(failing.writes()).toHaveLength(2);
  });

  it.each([
    ['old web events', { event_time: '2026-12-10T10:00:00Z', action_source: 'phone_call' }, 'Event 1 (Purchase) is older than 7 days.'], ['future events', { event_time: '2026-12-24T10:00:00Z' }, 'is in the future'], ['purchases without a value', { value: undefined }, 'value and currency'],
    ['a value without currency', { event_name: 'Lead', currency: undefined }, 'with a value but no currency'], ['unknown currencies', { currency: 'EUX' }, 'in a currency that does not exist (EUX)'], ['website events without a page', { action_source: 'website' }, 'event_source_url and user_agent'], ['people Meta cannot tell apart', { customer: { city: 'Berlin', country: 'DE' } }, 'without an email, phone'],
  ])('refuses %s', async (_name, change, message) => {
    const own = setup();
    await expect(own.provider.previewWrite(own.operation({ events: [{ ...sale, ...change }] }), guard)).rejects.toThrow(message);
  });

  it('refuses other pixels and pixels that take no store sales', async () => {
    const other = setup({ pixel: { id: '701' } }), web = setup({ pixel: { is_consolidated_container: false } });
    await expect(other.provider.previewWrite(other.operation({ events: [sale] }), guard)).rejects.toThrow('does not belong to the selected ad account');
    await expect(web.provider.previewWrite(web.operation({ events: [sale] }), guard)).rejects.toThrow('cannot take store sales yet');
    await expect(web.provider.previewWrite(web.operation({ events: [{ ...sale, action_source: 'phone_call' }] }), guard)).resolves.toBeDefined();
  });

  it('says what a file lacks', async () => {
    const preview = (csv: string, more: Row = {}) => { const own = setup({ csv }); return own.provider.previewWrite(own.operation({ ...file, ...more }), guard); }, defaults = { event_name: 'Lead', action_source: 'email' };
    await expect(preview('email,when\na@example.com,2026-12-22', { defaults })).rejects.toThrow('It has: when, email.');
    await expect(preview('email,when\na@example.com,2026-12-22', { defaults, columns: { event_time: 'when' } })).resolves.toBeDefined();
    await expect(preview('email,date\na@example.com,2026-12-22', { defaults: { action_source: 'email' } })).rejects.toThrow('Say what happened');
    await expect(preview('email,date\na@example.com,2026-12-22', { defaults: { event_name: 'Lead' } })).rejects.toThrow('Say where it happened');
    await expect(preview('email,date\na@example.com,2025-12-22', { defaults })).rejects.toThrow('No event in the file can be sent: 1 older than 7 days.');
  });

  it('leaves out rows with a currency that does not exist', async () => {
    const own = setup({ csv: 'email,date,value,currency\na@example.com,2026-12-22,5,EUR\nb@example.com,2026-12-22,5,EUX\n' });
    const preview = await own.provider.previewWrite(own.operation({ ...file, defaults: { event_name: 'Purchase', action_source: 'phone_call' } }), guard);
    expect(shown(preview)).toMatchObject({ Events: '1 Purchase', 'Total value': '5.00 EUR', 'Left out': '1 in a currency that does not exist (EUX)' });
  });

  it('hides plain customer data from approval cards and stored requests', () => {
    const own = setup();
    expect(own.tool.sensitiveInputs).toEqual(['events']);
    expect(JSON.stringify(own.operation({ events: [sale] }).payload)).not.toContain('mary@');
    expect(() => own.operation({ events: [sale], ...file })).toThrow('Pass one of media_id, file_path or events');
  });
});

describe('Meta event quality', () => {
  const rows = {
    event_match_quality: [{ event_name: 'PageView', event_match_quality: { composite_score: 4.1 } }, { event_name: 'Purchase', event_match_quality: { composite_score: 6.2, match_key_feedback: [{ identifier: 'user_agent', coverage: { percentage: 100 } }, { identifier: 'email', coverage: { percentage: 55.5 } }], diagnostics: [{ name: 'Server sending invalid match keys', solution: 'Check the format', percentage: 12 }] }, event_coverage: { percentage: 40, goal_percentage: 75 }, data_freshness: { upload_frequency: 'real_time' }, event_potential_aly_acr_increase: { percentage: 14 } }],
    event_spend: [{ event_name: 'Purchase', event_spend: { amount: 1089.5, currency_code: 'EUR' }, event_ad_sets: { data: [{ ad_set_id: '30', ad_set_name: 'Broad', event_use: 'Optimization' }] } }],
    value_diagnostics: [{ event_name: 'Purchase', value_diagnostics: [{ issue_type: 'MISSING_OR_INVALID_VALUE', issue_rate: 0.25 }] }],
    event_delay: [{ event_name: 'Purchase', event_delay: { pct_delayed_over_2h: 8, pct_delayed_over_24h: 1 } }],
  };
  const read = (own: ReturnType<typeof setup>) => own.provider.events.quality({ account_id: account, pixel_id: '700' });

  it('puts together what Meta says about each event', async () => {
    const own = setup({ quality: fields => Response.json({ web: Object.entries(rows).find(([key]) => fields.includes(`event_name,${key}{`))![1] }) }), result = await read(own);
    expect(result).toEqual({ pixel_id: '700', pixel_name: 'Shop', events: [
      { event: 'Purchase', match_quality: 6.2, sent_with: [{ key: 'user_agent', percent: 100 }, { key: 'email', percent: 55.5 }], problems: [{ problem: 'Server sending invalid match keys', advice: 'Check the format', percent: 12 }, { problem: 'Missing or invalid value', percent: 25 }], server_coverage_percent: 40, server_coverage_goal_percent: 75, arrives: 'real time', late_over_2h_percent: 8, late_over_24h_percent: 1, possible_gain_percent: 14, ad_spend: 1089.5, currency: 'EUR', used_by: [{ ad_set_id: '30', name: 'Broad', use: 'optimization' }] },
      { event: 'PageView', match_quality: 4.1 },
    ] });
    expect(own.tools.find(item => item.name === 'meta_event_quality')!.output!.parse(result)).toEqual(result);
    expect(own.writes()).toEqual([]);
  });

  it('works when Meta does not know the newer fields, or has no events', async () => {
    const own = setup({ quality: fields => fields.includes('event_match_quality') ? Response.json({ web: rows.event_match_quality }) : Response.json({ error: { message: 'Tried accessing nonexisting field', code: 100, type: 'OAuthException' } }, { status: 400 }) });
    await expect(read(own)).resolves.toMatchObject({ events: [{ event: 'PageView' }, { event: 'Purchase' }], not_available: ['ad spend', 'value problems', 'delay'] });
    await expect(read(setup())).resolves.toMatchObject({ events: [], note: expect.stringContaining('no recent website events') });
    await expect(read(setup({ quality: () => Response.json({ error: { message: 'No access', code: 200, type: 'OAuthException' } }, { status: 403 }) }))).rejects.toThrow('No access');
  });
});
