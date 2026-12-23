import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext, type AdProvider, type MediaLibrary } from '@adport/core';
import { afterEach, describe, expect, it } from 'vitest';
import { SnapchatAdsClient, SNAPCHAT_TOKEN_URL } from '../src/client.js';
import { SnapchatAdsProvider } from '../src/provider.js';

// Requests and spelling follow Snap's page about customer lists, read on 2026-12-23. Answers are simulated.
type Row = Record<string, any>;
const ACCOUNT = 'account-1';
const sha = (value: string) => createHash('sha256').update(value).digest('hex'), MARY = sha('mary@example.com');
const file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) }, dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const shown = (result: Row) => Object.fromEntries(result.preview.review.fields.map((field: Row) => [field.label, field.after]));

/** Uses the shared tool the way an assistant does: preview first, then apply with the ID. */
async function uploads(provider: AdProvider, csv: string) {
  const dir = await mkdtemp(join(tmpdir(), 'adport-lists-')); dirs.push(dir);
  const media = { read: async () => ({ bytes: new TextEncoder().encode(csv) }) } as unknown as MediaLibrary, engine = new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit')));
  const runtime = await createContext({ engine, media, providerModules: [{ provider, tools: [] }] }), call = (input: Row) => runtime.registry.call('customer_list_upload', { provider: 'snapchat', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>;
  return { preview: call, apply: async (input: Row) => call({ ...input, pending_operation_id: (await call(input)).pending_operation_id }) };
}

const envelope = (plural: string, singular: string, row: Row) => ({ request_status: 'SUCCESS', [plural]: [{ sub_request_status: 'SUCCESS', [singular]: row }] });
async function setup({ csv = '', audience = {}, uploaded }: { csv?: string; audience?: Row; uploaded?: number } = {}) {
  const writes: Array<{ method: string; path: string; body: Row }> = [], row = { id: '123456', ad_account_id: ACCOUNT, name: 'Customers', source_type: 'FIRST_PARTY', retention_in_days: 9999, approximate_number_users: 4200, ...audience };
  const client = new SnapchatAdsClient({ clientId: 'client', clientSecret: 'secret', refreshToken: 'refresh' }, async (raw, init = {}) => {
    if (String(raw) === SNAPCHAT_TOKEN_URL) return Response.json({ access_token: 'access', expires_in: 3600 });
    const path = new URL(String(raw)).pathname.replace('/v1/', '');
    if (init.method === 'GET' && path === 'segments/123456') return Response.json(envelope('segments', 'segment', row));
    const body = JSON.parse(String(init.body)); writes.push({ method: init.method!, path, body });
    return Response.json(path.endsWith('/users') ? envelope('users', 'user', { number_uploaded_users: uploaded ?? body.users[0].data.length }) : envelope('segments', 'segment', { ...body.segments[0], id: '777' }));
  });
  return { ...await uploads(new SnapchatAdsProvider(client), csv), writes };
}

describe('Snapchat customer lists', () => {
  it('creates a list whose members stay and sends one kind of data per request', async () => {
    const own = await setup({ csv: 'email,phone,gaid\nMary@example.com,+49 170 1234567,AB1234CD-E123-12FA-A123-123456789012\ntom@example.com,,' }), result = await own.apply({ new_audience: { name: 'Customers' }, ...file });
    expect(shown(result)).toEqual({ 'New audience': 'Customers', 'People to add': '2 people', 'Matched by': 'Email, phone, advertising ID' });
    expect(result.result).toMatchObject({ resourceIds: ['777'], details: { people_sent: 2, entries_received: 4 } });
    const users = (schema: string, ...values: string[]) => ({ method: 'POST', path: 'segments/777/users', body: { users: [{ schema: [schema], data: values.map(value => [value]) }] } });
    expect(own.writes).toEqual([
      { method: 'POST', path: `adaccounts/${ACCOUNT}/segments`, body: { segments: [{ name: 'Customers', source_type: 'FIRST_PARTY', retention_in_days: 9999, ad_account_id: ACCOUNT }] } },
      users('EMAIL_SHA256', MARY, sha('tom@example.com')), users('PHONE_SHA256', sha('491701234567')), users('MOBILE_AD_ID_SHA256', sha('ab1234cd-e123-12fa-a123-123456789012')),
    ]);
  });

  it('removes people and reports what Snapchat confirmed', async () => {
    const own = await setup({ uploaded: 0 }), result = await own.apply({ audience_id: '123456', action: 'remove', people: [{ email: 'mary@example.com' }] });
    expect(shown(result)).toMatchObject({ 'People to remove': '1 person', 'In the audience now': 'About 4,200' });
    expect(own.writes).toEqual([{ method: 'DELETE', path: 'segments/123456/users', body: { users: [{ id: '123456', schema: ['EMAIL_SHA256'], data: [[MARY]] }] } }]);
    expect(result.result.warnings).toEqual(['Snapchat confirmed 0 of 1 entries.']);
  });

  it.each([[{ source_type: 'PIXEL' }, 'add', 'only be added to a customer list'], [{ ad_account_id: 'other' }, 'add', 'not owned by the selected account'], [{}, 'replace', 'Snapchat cannot replace a list in one step']])('refuses %o with %s', async (audience, action, message) => {
    const own = await setup({ audience }); await expect(own.preview({ audience_id: '123456', action, people: [{ email: 'mary@example.com' }] })).rejects.toThrow(message); expect(own.writes).toEqual([]);
  });
});
