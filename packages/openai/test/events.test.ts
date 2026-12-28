import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaResolver, ResourceSecretStore, WriteOperation, WritePreview } from '@adport/core';
import { OpenAIAdsClient } from '../src/client.js';
import { OpenAIAdsProvider } from '../src/provider.js';
import { openaiTools } from '../src/tools.js';

// Requests, limits and data shapes follow OpenAI's Conversions API guide, supported events and conversion setup reference, read on 2026-12-25.
type Row = Record<string, unknown>;
const account = { id: 'adacct_123', name: 'Example', status: 'active', timezone: 'Europe/Berlin', currency_code: 'EUR' }, guard = { forcePausedCreation: true }, sha = (value: string) => createHash('sha256').update(value).digest('hex');
const file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) }, target = { event_source_id: 'px1', event_source: 'web' };
const sale = { event_name: 'Purchase', event_time: '2026-12-22T14:30:00+01:00', customer: { email: ' ALICE@example.com ', phone: '+1 (415) 555-2671' }, value: 49.9, currency: 'eur', event_source_url: 'https://shop.example/thanks' };

function setup(options: { csv?: string; key?: string | null; answers?: Array<{ status: number; body: unknown }>; created?: Row; broken?: boolean } = {}) {
  const calls: Array<{ url: string; auth: string; body: Row }> = [], answers = [...options.answers ?? []], stored = new Map<string, string>();
  const secrets: ResourceSecretStore = { has: async scope => stored.has(JSON.stringify(scope)), get: async scope => stored.get(JSON.stringify(scope)), delete: async scope => stored.delete(JSON.stringify(scope)), putIfAbsent: async () => { throw new Error('not used'); }, replace: async (scope, secret) => { if (options.broken) throw new Error(`disk ${secret}`); stored.set(JSON.stringify(scope), secret); } };
  if (options.key !== null) stored.set(JSON.stringify({ provider: 'openai', accountId: account.id, businessId: account.id, resourceId: 'conversions', credentialId: 'conversions-api-key' }), options.key ?? 'conv-secret');
  const media = { read: async () => ({ bytes: new TextEncoder().encode(options.csv ?? '') }) } as unknown as MediaResolver;
  const provider = new OpenAIAdsProvider(new OpenAIAdsClient({ apiKey: 'ads-secret' }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw));
    if (url.pathname === '/v1/ad_account') return Response.json(account);
    if (url.pathname === '/v1/conversions/pixels') return Response.json({ object: 'list', data: [{ id: 'cds_1', name: 'Shop', client_type: 'web', pixel_id: 'px1' }], first_id: null, last_id: null, has_more: false });
    calls.push({ url: url.href, auth: (init.headers as Record<string, string>).authorization!, body: JSON.parse(String(init.body)) as Row });
    if (url.pathname === '/v1/conversions/api_keys') return Response.json(options.created ?? { api_key: 'new-secret', name: 'Adport conversions', api_key_id: 'key_9' });
    const answer = answers.shift();
    return Response.json(answer?.body ?? {}, { status: answer?.status ?? 200 });
  }) as typeof fetch), media, secrets), tools = openaiTools(provider);
  const operation = (payload: Row, name = 'openai_send_conversion_events'): WriteOperation => { const { account_id: _account, ...parsed } = tools.find(item => item.name === name)!.input.parse({ account_id: account.id, ...payload }) as Row; return { tool: name, provider: 'openai', accountId: account.id, kind: 'create', payload: parsed }; };
  return { provider, tools, operation, calls, stored, secrets };
}
const shown = (preview: WritePreview) => Object.fromEntries(preview.review!.fields.map(field => [field.label, field.after]));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('OpenAI conversion events', () => {
  it('lets OpenAI check the events in the preview and saves them after approval', async () => {
    const own = setup(), op = own.operation({ ...target, events: [
      { ...sale, event_id: 'order-1', content_ids: ['sku-1'], content_type: 'product', customer: { ...sale.customer, external_id: 'User_1', ip_address: '203.0.113.7', user_agent: 'Mozilla/5.0', oppref: 'click', obref: 'cookie' } },
      { ...sale, event_name: 'Quiz_Finished', event_id: 'q1', value: 500, currency: 'JPY', customer: { email: 'b@example.com' } }, { ...sale, event_name: 'lead', event_id: 'l1', value: undefined, currency: undefined, content_ids: ['x'], customer: { oppref: 'click' } },
    ] }), preview = await own.provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: true, summary: 'Send 3 conversion events to OpenAI pixel "Shop"' });
    expect(shown(preview)).toMatchObject({ Events: '1 order_created, 1 Quiz_Finished, 1 lead_created', 'Total value': '49.90 EUR, 500.00 JPY', Where: 'Website', 'Matched by': 'Email, phone, customer ID, IP address, browser, ad click, browser ID' });
    expect(own.calls).toHaveLength(1);
    expect(own.calls[0]).toEqual({ url: 'https://bzr.openai.com/v1/events?pid=px1', auth: 'Bearer conv-secret', body: { validate_only: true, integration_source: 'adport', events: [
      { id: 'order-1', type: 'order_created', timestamp_ms: Date.UTC(2026, 11, 22, 13, 30), action_source: 'web', source_url: 'https://shop.example/thanks', oppref: 'click',
        user: { emails_sha256: [sha('alice@example.com')], phone_numbers_sha256: ['758fbf68945f21c416814c539ab578876c8d98fb69e6da692def92cd52417fe0'], external_ids_sha256: [sha('User_1')], ip_address: '203.0.113.7', user_agent: 'Mozilla/5.0', obref: 'cookie' },
        data: { type: 'contents', amount: 4990, currency: 'EUR', contents: [{ id: 'sku-1', content_type: 'product' }] } },
      { id: 'q1', type: 'custom', custom_event_name: 'quiz_finished', timestamp_ms: expect.any(Number), action_source: 'web', source_url: 'https://shop.example/thanks', user: { emails_sha256: [sha('b@example.com')] }, data: { type: 'custom', amount: 500, currency: 'JPY' } },
      { id: 'l1', type: 'lead_created', timestamp_ms: expect.any(Number), action_source: 'web', source_url: 'https://shop.example/thanks', oppref: 'click', data: { type: 'customer_action' } },
    ] } });
    await expect(own.provider.applyWrite(op, guard)).resolves.toEqual({ applied: true, resourceIds: ['px1'], details: { event_source_id: 'px1', events_sent: 3 } });
    expect(own.calls).toHaveLength(2);
    expect(own.calls[1]!.body).toEqual({ ...own.calls[0]!.body, validate_only: false });
    expect(JSON.stringify([preview, own.calls, op])).not.toMatch(/alice@|5552671/i);
  });

  it('binds the approval to the rows that could be sent at the time of the preview', async () => {
    const own = setup({ csv: 'email,date\na@example.com,2026-12-22T10:00:00Z\nb@example.com,2026-12-23T10:10:00Z\n' }), op = own.operation({ ...target, event_source: 'physical_store', ...file, defaults: { event_name: 'purchase' } }), { fingerprint } = await own.provider.previewWrite(op, guard);
    vi.setSystemTime(new Date('2026-12-23T10:05:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).toBe(fingerprint);
    vi.setSystemTime(new Date('2026-12-23T10:12:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).not.toBe(fingerprint);
  });

  it('reads a file, leaves out what OpenAI refuses and gives rows an ID that stays the same', async () => {
    const own = setup({ csv: 'Bestellnummer;Datum;E-Mail;Betrag\n1;22.12.2026;alice@example.com;"49,90"\n2;1.12.2026;tom@example.com;"5,00"\n3;22.12.2026;;"5,00"\n' }), op = own.operation({ ...target, event_source: 'physical_store', ...file, defaults: { event_name: 'purchase', currency: 'eur' } }), preview = await own.provider.previewWrite(op, guard);
    expect(shown(preview)).toMatchObject({ Events: '1 order_created', Where: 'Store', 'Left out': '1 older than 7 days, which OpenAI does not take, 1 without an email, phone, click ID or other data to match a person' });
    await own.provider.applyWrite(op, guard);
    const [checked, sent] = own.calls.map(call => (call.body.events as Row[])[0]!);
    expect(checked).toMatchObject({ id: expect.stringMatching(/^adport-[a-f0-9]{32}$/), action_source: 'physical_store', data: { amount: 4990 } });
    expect(sent).toEqual(checked);
  });

  it('sends 1,000 events at a time and says how many arrived', async () => {
    const csv = `email,date\n${Array.from({ length: 1002 }, (_, index) => `p${index}@example.com,2026-12-22`).join('\n')}`, own = setup({ csv, answers: [{ status: 200, body: {} }, { status: 500, body: { error: { message: 'Down conv-secret' } } }] });
    const failure = own.provider.applyWrite(own.operation({ ...target, event_source: 'offline', ...file, defaults: { event_name: 'Lead' } }), guard);
    await expect(failure).rejects.toThrow(/OpenAI received 1,000 of 1,002 events, then stopped: openai: HTTP 500\. Down \[redacted\]/);
    expect(own.calls.map(call => (call.body.events as unknown[]).length)).toEqual([1000, 2]);
  });

  it('shows what OpenAI says about an event before the approval', async () => {
    const own = setup({ answers: [{ status: 400, body: { error: { message: 'events[0].source_url is invalid' } } }, { status: 401, body: {} }] }), op = own.operation({ ...target, events: [sale] });
    await expect(own.provider.previewWrite(op, guard)).rejects.toThrow('events[0].source_url is invalid');
    await expect(own.provider.previewWrite(op, guard)).rejects.toThrow('openai_create_conversions_key replaces it');
  });

  it.each([
    ['old events', { event_time: '2026-12-10T10:00:00Z' }, 'Event 1 (order_created) is older than 7 days'], ['future events', { event_time: '2026-12-24T10:00:00Z' }, 'in the future'], ['names with spaces', { event_name: 'Quiz finished' }, 'an event name OpenAI does not take'], ['app events', { event_name: 'app_opened' }, 'an event name OpenAI does not take'],
    ['events without a person', { customer: {} }, 'without an email'], ['website events without a page', { event_source_url: undefined }, 'without event_source_url'], ['a value without currency', { currency: undefined }, 'with a value but no currency'], ['unknown currencies', { currency: 'QQQ' }, 'a currency that does not exist (QQQ)'],
  ])('refuses %s', async (_name, change, message) => {
    const own = setup();
    await expect(own.provider.previewWrite(own.operation({ ...target, events: [{ ...sale, ...change }] }), guard)).rejects.toThrow(message);
    expect(own.calls).toEqual([]);
  });

  it('needs a source of this account and a key', async () => {
    const own = setup();
    await expect(own.provider.previewWrite(own.operation({ ...target, event_source_id: 'px2', events: [sale] }), guard)).rejects.toThrow('no conversion source with this pixel_id');
    await expect(setup({ key: null }).provider.previewWrite(own.operation({ ...target, events: [sale] }), guard)).rejects.toThrow('openai_create_conversions_key creates it once');
    expect(own.tools.find(item => item.name === 'openai_send_conversion_events')!.sensitiveInputs).toEqual(['events']);
  });
});

describe('OpenAI conversions key', () => {
  it('creates the key after approval, keeps it private and uses it', async () => {
    const own = setup({ key: null }), op = own.operation({}, 'openai_create_conversions_key'), preview = await own.provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: false, review: { title: 'Create conversions key' } });
    expect(own.calls).toEqual([]);
    const result = await own.provider.applyWrite(op, guard);
    expect(result).toEqual({ applied: true, resourceIds: ['key_9'], details: { stored_in_adport: true, next_tool: 'openai_send_conversion_events' } });
    expect(own.calls).toEqual([{ url: 'https://api.ads.openai.com/v1/conversions/api_keys', auth: 'Bearer ads-secret', body: { name: 'Adport conversions' } }]);
    await own.provider.previewWrite(own.operation({ ...target, events: [sale] }), guard);
    expect(own.calls.at(-1)!.auth).toBe('Bearer new-secret');
  });

  it('replaces a key, and never shows it when it cannot be stored', async () => {
    const own = setup(), op = own.operation({}, 'openai_create_conversions_key');
    expect((await own.provider.previewWrite(op, guard)).review!.title).toBe('Replace conversions key');
    await own.provider.applyWrite(op, guard);
    expect([...own.stored.values()]).toEqual(['new-secret']);
    const failure = setup({ key: null, broken: true }).provider.applyWrite(op, guard);
    await expect(failure).rejects.toThrow('Revoke "Adport conversions" in OpenAI Ads Manager');
    await expect(failure).rejects.not.toThrow(/new-secret/);
    const kept = setup({ broken: true });
    await expect(kept.provider.applyWrite(op, guard)).rejects.toThrow('Adport still has the old key. Revoke the newest "Adport conversions" in OpenAI Ads Manager');
    expect([...kept.stored.values()]).toEqual(['conv-secret']);
  });
});
