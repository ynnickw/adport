import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resourceSecretKey, type MediaResolver, type ResourceSecretScope, type ResourceSecretStore, type WriteOperation } from '@adport/core';
import { SPOTIFY_TOKEN_URL, SpotifyAdsClient } from '../src/client.js';
import { SpotifyAdsProvider } from '../src/provider.js';
import { spotifyTools } from '../src/tools.js';

// The request follows Spotify's CAPI Setup Guide, read on 2026-12-25. Every answer below is simulated.
type Row = Record<string, unknown>;
const id = (last: number) => `10000000-0000-4000-8000-00000000000${last}`, [A, B, D, C, T] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string];
const guard = { forcePausedCreation: true }, sha = (value: string) => createHash('sha256').update(value).digest('hex'), KEY = 'capi-secret';
const sale = { event_name: 'Purchase', event_time: '2026-12-22T14:30:00+01:00', customer: { email: ' Person@Example.com ' }, value: 49.9, currency: 'eur' }, target = { event_source_id: D, event_source: 'web' };

function setup({ stored = true, active = true, csv = '', answer }: { stored?: boolean; active?: boolean; csv?: string; answer?: (call: number) => Response } = {}) {
  const calls: Array<{ url: string; auth: string; body: { conversion_events: { capi_connection_id: string; events: Row[] } } }> = [];
  const own = resourceSecretKey({ provider: 'spotify', accountId: A, businessId: B, resourceId: C, credentialId: T });
  const secrets = { has: async () => stored, get: async (scope: ResourceSecretScope) => stored && resourceSecretKey(scope) === own ? KEY : undefined } as unknown as ResourceSecretStore;
  const client = new SpotifyAdsClient({ clientId: 'client', clientSecret: 'secret', refreshToken: 'refresh' }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = String(raw), route = url.replace('https://api-partner.spotify.com/ads/v3/', '');
    if (url === SPOTIFY_TOKEN_URL) return Response.json({ access_token: 'access', expires_in: 3600 });
    if (route === `ad_accounts/${A}`) return Response.json({ id: A, business_id: B });
    if (route === `businesses/${B}/datasets/${D}`) return Response.json({ id: D, name: 'Shop', capi_integration: { capi_connection_id: C, dataset_id: D }, shared_ad_accounts: [{ id: A }] });
    if (route === `businesses/${B}/capi/${C}`) return Response.json({ capi_connection_id: C, dataset_id: D });
    if (route === `businesses/${B}/capi/${C}/tokens`) return Response.json({ data: active ? [{ capi_auth_token_id: T, created_at: '2026-12-01T00:00:00Z' }] : [] });
    if (new URL(url).hostname !== 'capi.spotify.com') throw new Error(`Unexpected ${init.method} ${url}`);
    calls.push({ url, auth: (init.headers as Record<string, string>).authorization!, body: JSON.parse(String(init.body)) });
    return answer?.(calls.length) ?? Response.json({});
  }) as typeof fetch);
  const provider = new SpotifyAdsProvider(client, { read: async () => ({ bytes: new TextEncoder().encode(csv) }) } as unknown as MediaResolver, { resourceSecrets: secrets }), tool = spotifyTools(provider).find(item => item.name === 'spotify_send_conversion_events')!;
  const operation = (payload: Row): WriteOperation => { const { account_id: _account, ...parsed } = tool.input.parse({ account_id: A, ...payload }) as Row; return { tool: tool.name, provider: 'spotify', accountId: A, kind: 'create', payload: parsed }; };
  return { provider, operation, calls };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('Spotify conversion events', () => {
  it('sends hashed people with the credential stored in Adport', async () => {
    const own = setup(), op = own.operation({ ...target, events: [{ ...sale, event_id: 'order-1', event_source_url: 'https://shop.example/thanks', customer: { ...sale.customer, phone: '+49 30 123456', ip_address: '203.0.113.7' } }] }), preview = await own.provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: false, summary: 'Send 1 conversion event to Spotify dataset "Shop"' });
    expect(own.calls).toEqual([]);
    const result = await own.provider.applyWrite(op, guard);
    expect(result).toEqual({ applied: true, resourceIds: [D], details: { event_source_id: D, event_source: 'web', events_sent: 1, events_received: 1 } });
    expect(own.calls).toEqual([{ url: 'https://capi.spotify.com/capi-direct/events/', auth: `Bearer ${KEY}`, body: { conversion_events: { capi_connection_id: C, events: [{ event_name: 'PURCHASE', event_id: 'order-1', event_time: '2026-12-22T13:30:00.000Z', action_source: 'WEB', event_source_url: 'https://shop.example/thanks',
      user_data: { ip_address: '203.0.113.7', hashed_emails: [sha('person@example.com')], hashed_phone_number: sha('+4930123456') }, event_details: { currency: 'EUR', amount: 49.9 } }] } } }]);
    expect(JSON.stringify([preview, result])).not.toMatch(/capi-secret|person@/i);
  });

  it('binds the approval to the rows that could be sent at the time of the preview', async () => {
    const own = setup({ csv: 'email,date\na@example.com,2026-12-22T10:00:00Z\nb@example.com,2026-12-23T10:10:00Z\n' }), op = own.operation({ ...target, media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64), defaults: { event_name: 'Lead' } }), { fingerprint } = await own.provider.previewWrite(op, guard);
    vi.setSystemTime(new Date('2026-12-23T10:05:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).toBe(fingerprint);
    vi.setSystemTime(new Date('2026-12-23T10:12:00Z'));
    expect((await own.provider.previewWrite(op, guard)).fingerprint).not.toBe(fingerprint);
  });

  it('sends 100 events at a time and passes on what Spotify says', async () => {
    const csv = `email,date\n${Array.from({ length: 101 }, (_, index) => `p${index}@example.com,2026-12-01`).join('\n')}`, own = setup({ csv, answer: call => call === 1 ? Response.json({}) : new Response(`Bad event ${KEY}`, { status: 400 }) });
    await expect(own.provider.applyWrite(own.operation({ event_source_id: D, event_source: 'offline', media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64), defaults: { event_name: 'lead' } }), guard)).rejects.toThrow('Spotify received 100 of 101 events, then stopped: spotify: HTTP 400. Bad event [redacted]');
    expect(own.calls.map(call => call.body.conversion_events.events.length)).toEqual([100, 1]);
    const fresh = setup({ answer: () => new Response('', { status: 401 }) });
    await expect(fresh.provider.applyWrite(fresh.operation({ ...target, events: [sale] }), guard)).rejects.toThrow('can need 20 minutes');
  });

  it.each([['stored', { stored: false }], ['active', { active: false }]])('needs a credential that is %s', async (_name, options) => {
    const own = setup(options);
    await expect(own.provider.previewWrite(own.operation({ ...target, events: [sale] }), guard)).rejects.toThrow('spotify_create_capi_credential creates one');
  });

  it.each([['old events', { event_time: '2026-11-20T10:00:00Z' }, 'older than 30 days'], ['own names', { event_name: 'Quiz' }, 'use CUSTOM_EVENT_1'], ['free purchases', { value: 0 }, 'without a value above 0'], ['events of nobody', { customer: {} }, 'without an email, phone or IP address']])('refuses %s', async (_name, change, message) => {
    const own = setup();
    await expect(own.provider.previewWrite(own.operation({ ...target, events: [{ ...sale, ...change }] }), guard)).rejects.toThrow(message);
  });
});
