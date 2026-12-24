import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext, type AdProvider, type MediaLibrary } from '@adport/core';
import { afterEach, describe, expect, it } from 'vitest';
import { customAudienceFixture, CUSTOM_ACCOUNT, CUSTOM_AUDIENCE, NEW_CUSTOM_AUDIENCE } from './custom-audience-fixture.js';

// Spelling follows TikTok's guide for customer files, read on 2026-12-23. Requests follow the v1.3 docs and SDK f809c396, as in custom-audiences.test.ts.
// Answers are simulated.
type Row = Record<string, any>;
const ACCOUNT = CUSTOM_ACCOUNT;
const sha = (value: string) => createHash('sha256').update(value).digest('hex'), MARY = sha('mary@example.com');
const file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) }, dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const shown = (result: Row) => Object.fromEntries(result.preview.review.fields.map((field: Row) => [field.label, field.after]));

/** Uses the shared tool the way an assistant does: preview first, then apply with the ID. */
async function uploads(provider: AdProvider, csv: string) {
  const dir = await mkdtemp(join(tmpdir(), 'adport-lists-')); dirs.push(dir);
  const media = { read: async () => ({ bytes: new TextEncoder().encode(csv) }) } as unknown as MediaLibrary, engine = new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit')));
  const runtime = await createContext({ engine, media, providerModules: [{ provider, tools: [] }] }), call = (input: Row) => runtime.registry.call('customer_list_upload', { provider: 'tiktok', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>;
  return { preview: call, apply: async (input: Row) => call({ ...input, pending_operation_id: (await call(input)).pending_operation_id }) };
}

const csv = 'email;phone;idfa;name\nMary@example.com;+49 170 1234567;;Mary\n;;AB1234CD-E123-12FA-A123-123456789012;Tom', PHONE = sha('+491701234567'), PHONE_ID = sha('ab1234cd-e123-12fa-a123-123456789012');
async function setup(audience: Row = {}) {
  const f = customAudienceFixture(); Object.assign(f.state.rows[0]!, { calculate_type: 'MULTIPLE_TYPES' }, audience);
  const sent = async () => Promise.all(f.writes().map(async ({ url, body, form }) => ({ path: url.pathname.split('/custom_audience/')[1], ...(body ? { body } : { type: form!.get('calculate_type'), file: await (form!.get('file') as File).text() }) })));
  return { ...f, ...await uploads(f.provider, csv), sent };
}

describe('TikTok customer lists', () => {
  it('uploads a hashed file and creates the audience from it', async () => {
    const f = await setup(), result = await f.apply({ new_audience: { name: 'Customers' }, ...file });
    expect(shown(result)).toEqual({ 'New audience': 'Customers', 'People to add': '2 people', 'Matched by': 'Email, phone, advertising ID', 'Columns not used': 'name' });
    expect(result.preview.review.notices).toContain('TikTok shows ads to a list once it matches at least 1,000 people. This one is shorter.');
    expect(result.result).toMatchObject({ resourceIds: [NEW_CUSTOM_AUDIENCE], details: { audience_id: NEW_CUSTOM_AUDIENCE, people_sent: 2 } });
    expect(await f.sent()).toEqual([
      { path: 'file/upload/', type: 'MULTIPLE_TYPES', file: `email_sha256,phone_sha256,maid_sha256\n${MARY},${PHONE},\n,,${PHONE_ID}\n` },
      { path: 'create/', body: { advertiser_id: ACCOUNT, custom_audience_name: 'Customers', calculate_type: 'MULTIPLE_TYPES', file_paths: ['native_file_handle'], audience_enhancement: false, audience_sub_type: 'NORMAL' } },
    ]);
  });

  it.each([['add', 'APPEND'], ['remove', 'REMOVE'], ['replace', 'REPLACE']])('can %s people', async (action, native) => {
    const f = await setup(); await f.apply({ audience_id: CUSTOM_AUDIENCE, action, ...file });
    expect((await f.sent())[1]).toEqual({ path: 'update/', body: { advertiser_id: ACCOUNT, custom_audience_id: CUSTOM_AUDIENCE, file_paths: ['native_file_handle'], action: native } });
  });

  it('keeps to the kind of data the audience was made with', async () => {
    const f = await setup({ calculate_type: 'PHONE_SHA256' }), result = await f.apply({ audience_id: CUSTOM_AUDIENCE, ...file });
    expect(shown(result)).toMatchObject({ 'People to add': '1 person', 'Matched by': 'Phone', 'Left out': '1 without a usable phone' });
    expect((await f.sent())[0]).toEqual({ path: 'file/upload/', type: 'PHONE_SHA256', file: `${PHONE}\n` });
  });

  it.each([
    [{ type: 'Lookalike Audience' }, 'only be added to a customer list'], [{ is_creator: false, owner_id: '7111000000000000009' }, 'belongs to another TikTok account'], [{ is_valid: false }, 'not ready'], [{ calculate_type: 'IDFA_MD5' }, 'older format'],
  ])('refuses %o', async (audience, message) => { const f = await setup(audience); await expect(f.preview({ audience_id: CUSTOM_AUDIENCE, ...file })).rejects.toThrow(message); expect(f.writes()).toEqual([]); });

  it('says that nobody was added when TikTok refuses the file', async () => {
    const f = await setup(); f.state.hook = call => call.url.pathname.endsWith('/create/') ? Response.json({ code: 40002, message: 'Invalid', data: {} }) : undefined;
    await expect(f.apply({ new_audience: { name: 'Customers' }, ...file })).rejects.toThrow(/TikTok took none of the people[^]*No new audience was confirmed/);
  });
});
