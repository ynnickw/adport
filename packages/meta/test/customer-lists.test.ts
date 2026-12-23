import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { MediaResolver, WriteOperation, WritePreview } from '@adport/core';
import { MetaGraphClient } from '../src/client.js';
import { hashed, normalized } from '../src/people.js';
import { MetaAdsProvider } from '../src/provider.js';
import { metaTools } from '../src/tools.js';

// Requests, hashes and answers follow Meta's customer file guide, its customer information parameters and Business SDK v27.0.2,
// read on 2026-12-23. Customer lists have no dry run, so every answer to a write below is simulated.
type Row = Record<string, unknown>;
const account = '1234', guard = { forcePausedCreation: true }, sha = (value: string) => createHash('sha256').update(value).digest('hex');
const MARY = 'f1904cf1a9d73a55fa5de0ac823c4403ded71afd4c3248d00bdcd0866552bb79', JOHN = '62a14e44f765419d10fea99367361a727c12365e2520f32218d505ed9aa0f62f';
const file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) };

function setup(options: { csv?: string; audience?: Row; answers?: Array<Row | Response> } = {}) {
  const calls: Array<{ method: string; path: string; body: Row }> = [], answers = [...options.answers ?? []];
  const media = { read: async () => ({ bytes: new TextEncoder().encode(options.csv ?? '') }) } as unknown as MediaResolver;
  const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), path = url.pathname.replace('/v26.0/', ''), body = Object.fromEntries([...new URLSearchParams(String(init.body ?? '')), ...(init.method === 'DELETE' ? url.searchParams : [])].map(([key, value]) => { try { return [key, JSON.parse(value)]; } catch { return [key, value]; } }));
    calls.push({ method: init.method!, path, body });
    if (init.method !== 'GET') { const next = answers.shift(); return next instanceof Response ? next : Response.json(next ?? (path.endsWith('customaudiences') ? { id: '901' } : { audience_id: '900', session_id: '1', num_received: (body.payload as { data: unknown[] }).data.length, num_invalid_entries: 0 })); }
    if (path === '900') return Response.json({ id: '900', account_id: account, name: 'Newsletter', subtype: 'CUSTOM', operation_status: { code: 200 }, permission_for_actions: { can_edit: true }, approximate_count_lower_bound: 4000, approximate_count_upper_bound: 4700, ...options.audience });
    throw new Error(`Unexpected call ${init.method} ${path}`);
  }) as typeof fetch), undefined, media), tool = metaTools(provider).find(item => item.name === 'meta_upload_customer_list')!;
  const operation = (payload: Row): WriteOperation => { const { account_id: _account, ...parsed } = tool.input.parse({ account_id: account, ...payload }) as Row; return { tool: tool.name, provider: 'meta', accountId: account, kind: 'update', payload: parsed }; };
  return { provider, tool, operation, writes: () => calls.filter(call => call.method !== 'GET') };
}
const shown = (preview: WritePreview) => Object.fromEntries(preview.review!.fields.map(field => [field.label, field.after]));

describe('customer data for Meta', () => {
  it('matches the hashes in the documentation of Meta', () => {
    expect(hashed('email', ' John_Smith@gmail.com ')).toBe(JOHN);
    expect(hashed('phone', '+1 (650) 555-1212')).toBe('e323ec626319ca94ee8bff2e4c87cf613be6ea19919ed1364124e16807ab3176');
    expect(hashed('first_name', 'Mary')).toBe('6915771be1c5aa0c886870b6951b03d7eafc121fea0e80a5ea83beb7c449f4ec');
    expect(hashed('country', 'US')).toBe('79adb2a2fce5c6ba215fe5f27f532d4e7edbac4b6a5e09e1ef3a08084a904621');
    expect(hashed('email', 'mary@example.com')).toBe(MARY);
    expect(hashed('email', MARY.toUpperCase())).toBe(MARY);
  });

  it.each([
    ['phone', '+49 (0)170 1234567', undefined, '491701234567'], ['phone', '0049 170 1234567', undefined, '491701234567'], ['phone', '0170 1234567', '49', '491701234567'], ['phone', '0170 1234567', undefined, undefined],
    ['phone', '49 170 1234567', '49', '491701234567'], ['phone', '4.917E+11', '49', undefined], ['phone', '(650) 555-1212', '1', '16505551212'],
    ['email', 'not an email', undefined, undefined], ['last_name', "O'Neill-Smith", undefined, 'oneillsmith'], ['first_name', 'Jörg', undefined, 'jörg'], ['city', 'New York', undefined, 'newyork'],
    ['zip', '94035-1234', undefined, '94035'], ['zip', 'SW1A 1AA', undefined, 'sw1a1aa'], ['country', 'Deutschland', undefined, 'de'], ['country', 'United Kingdom', undefined, 'gb'], ['country', 'France', undefined, 'fr'], ['country', 'Atlantis', undefined, undefined], ['external_id', ' Ab-12 ', undefined, 'Ab-12'],
  ] as const)('prepares %s "%s"', (key, raw, code, result) => { expect(normalized(key, raw, code)).toBe(result); });
});

describe('Meta customer lists', () => {
  it('reads an Excel export, shows what it found and sends only hashes', async () => {
    const own = setup({ csv: '﻿E-Mail;Telefon;Vorname;Filiale;Umsatz\r\nmary@example.com;0170 1234567;Mary;7;10,00\r\nMary@Example.com ;0170 1234567;Mary;8;5,00\r\n;;Tom;9;1,00\r\nkaputt;;;10;2,00\r\n' });
    const op = own.operation({ audience_id: '900', ...file, phone_country_code: '49' }), preview = await own.provider.previewWrite(op, guard);
    expect(shown(preview)).toEqual({ 'People to add': '1 person', 'Matched by': 'Email, phone, first name', 'Left out': '2 without a usable email, phone or ID, 1 listed twice', 'Columns not used': 'Filiale, Umsatz' });
    expect(preview).toMatchObject({ serverValidated: false, summary: 'Add 1 person to Meta audience "Newsletter"' });
    expect(own.writes()).toEqual([]);
    expect((await own.provider.previewWrite(op, { ...guard, applying: true })).changes).toEqual(preview.changes);
    await expect(own.provider.applyWrite(op, guard)).resolves.toMatchObject({ applied: true, resourceIds: ['900'], details: { audience_id: '900', people_sent: 1, people_received: 1 } });
    expect(own.writes()).toEqual([{ method: 'POST', path: '900/users', body: { payload: { schema: ['EMAIL', 'PHONE', 'FN'], data: [[MARY, sha('491701234567'), sha('mary')]] }, session: { session_id: expect.any(Number), batch_seq: 1, last_batch_flag: true, estimated_num_total: 1 } } }]);
    expect(JSON.stringify([preview, own.writes()])).not.toMatch(/mary@|1234567|"mary"/i);
  });

  it('never keeps plain values from a list passed directly', () => {
    const own = setup(), op = own.operation({ audience_id: '900', people: [{ email: 'mary@example.com', phone: '+49 170 1234567', external_id: 'c-1', mobile_ad_id: 'AB1234CD-E123-12FG-J123-123456789012'.replace(/[GJ]/g, 'a') }] });
    expect(op.payload).toMatchObject({ people: [{ email: MARY, phone: sha('491701234567'), external_id: sha('c-1'), mobile_ad_id: 'ab1234cd-e123-12fa-a123-123456789012' }] });
    expect(own.operation({ audience_id: '900', people: (op.payload as { people: Row[] }).people }).payload).toEqual(op.payload);
    expect(own.tool.sensitiveInputs).toEqual(['people']);
    expect(() => own.operation({ audience_id: '900', people: [{ phone: '0170 1234567' }] })).toThrow('Phone numbers need their country code');
  });

  it('creates a list and splits it into batches of one session', async () => {
    const own = setup({ csv: `email\n${Array.from({ length: 20_001 }, (_, index) => `p${index}@example.com`).join('\n')}`, answers: [{ id: '901' }, { num_received: 10_000, num_invalid_entries: 0 }, { num_received: 20_000, num_invalid_entries: 3 }, { num_received: 20_001, num_invalid_entries: 3 }] });
    const op = own.operation({ new_audience: { name: 'Customers', customer_file_source: 'USER_PROVIDED_ONLY' }, ...file, limited_data_use: true }), preview = await own.provider.previewWrite(op, guard);
    expect(preview.review).toMatchObject({ kind: 'create', subject: 'Customers' });
    expect(shown(preview)).toEqual({ 'New audience': 'Customers', 'People to add': '20,001 people', 'Matched by': 'Email', 'Limited Data Use': 'On' });
    await expect(own.provider.applyWrite(op, guard)).resolves.toMatchObject({ resourceIds: ['901'], details: { people_sent: 20_001, people_received: 20_001, people_meta_could_not_read: 3 }, warnings: ['Meta could not read 3 of the entries.'] });
    const [created, ...batches] = own.writes();
    expect(created).toMatchObject({ path: 'act_1234/customaudiences', body: { name: 'Customers', customer_file_source: 'USER_PROVIDED_ONLY', subtype: 'CUSTOM' } });
    const sessions = batches.map(call => call.body.session as Row), payloads = batches.map(call => call.body.payload as { schema: string[]; data: unknown[][] });
    expect(sessions.map(({ batch_seq, last_batch_flag }) => [batch_seq, last_batch_flag])).toEqual([[1, false], [2, false], [3, true]]);
    expect(new Set(sessions.map(item => item.session_id)).size).toBe(1);
    expect(payloads.map(item => item.data.length)).toEqual([10_000, 10_000, 1]);
    expect(payloads[2]).toEqual({ schema: ['EMAIL', 'DATA_PROCESSING_OPTIONS'], data: [[sha('p20000@example.com'), ['LDU']]] });
  });

  it('removes and replaces people', async () => {
    const people = [{ email: 'mary@example.com' }], remove = setup(), removal = remove.operation({ audience_id: '900', action: 'remove', people }), shownRemoval = await remove.provider.previewWrite(removal, guard);
    expect(shown(shownRemoval)).toMatchObject({ 'People to remove': '1 person', 'In the audience now': 'About 4,000 to 4,700' });
    await remove.provider.applyWrite(removal, guard);
    expect(remove.writes()).toEqual([{ method: 'DELETE', path: '900/users', body: { payload: { schema: ['EMAIL'], data: [[MARY]] } } }]);
    const replace = setup(), op = replace.operation({ audience_id: '900', action: 'replace', people }), preview = await replace.provider.previewWrite(op, guard);
    expect(preview.review!.notices![0]).toBe('Everyone who is not in this list is removed from the audience.');
    await replace.provider.applyWrite(op, guard);
    expect(replace.writes()[0]).toMatchObject({ method: 'POST', path: '900/usersreplace', body: { session: { batch_seq: 1, last_batch_flag: true } } });
  });

  it('says how far it came when Meta stops', async () => {
    const csv = `email\n${Array.from({ length: 10_001 }, (_, index) => `p${index}@example.com`).join('\n')}`, failure = () => Response.json({ error: { message: 'Terms not accepted', code: 2650, type: 'OAuthException' } }, { status: 400 });
    const own = setup({ csv, answers: [{ num_received: 10_000 }, failure()] });
    await expect(own.provider.applyWrite(own.operation({ audience_id: '900', ...file }), guard)).rejects.toThrow(/Meta took 10,000 of 10,001 people, then stopped:.*Terms not accepted[^]*You can send the same list again\. Nobody is counted twice\./);
    const replacing = setup({ csv, answers: [{ num_received: 10_000 }, failure()] });
    await expect(replacing.provider.applyWrite(replacing.operation({ audience_id: '900', action: 'replace', ...file }), guard)).rejects.toThrow('The audience now holds only the people sent so far.');
    const fresh = setup({ answers: [{ id: '901' }, failure()] });
    await expect(fresh.provider.applyWrite(fresh.operation({ new_audience: { name: 'Customers', customer_file_source: 'USER_PROVIDED_ONLY' }, people: [{ email: 'mary@example.com' }] }), guard)).rejects.toThrow(/none of the people[^]*with audience_id 901/);
  });

  it.each([
    ['another kind of audience', { subtype: 'LOOKALIKE' }, 'add', 'only be added to a customer list'], ['a shared audience', { permission_for_actions: { can_edit: false } }, 'add', 'does not let this ad account edit'],
    ['a restricted audience', { operation_status: { code: 471 } }, 'add', 'Meta restricted this audience'], ['an audience that still updates', { operation_status: { code: 414 } }, 'replace', 'still updating'], ['customer values', { is_value_based: true }, 'replace', 'customer values'],
  ])('refuses %s', async (_name, audience, action, message) => {
    const own = setup({ audience });
    await expect(own.provider.previewWrite(own.operation({ audience_id: '900', action, people: [{ email: 'mary@example.com' }] }), guard)).rejects.toThrow(message);
  });

  it('explains a file it cannot use', async () => {
    const preview = (csv: string, more: Row = {}) => { const own = setup({ csv }); return own.provider.previewWrite(own.operation({ audience_id: '900', ...file, ...more }), guard); };
    await expect(preview('Name;Contact\nMary;mary@example.com')).rejects.toThrow('It has: Name, Contact.');
    expect(shown(await preview('Name;Contact\nMary;mary@example.com', { columns: { email: 'Contact' } }))).toMatchObject({ 'Matched by': 'Email', 'Columns not used': 'Name' });
    await expect(preview('Name\nMary', { columns: { email: 'Mail' } })).rejects.toThrow('The file has no column "Mail"');
    await expect(preview('phone\n0170 1234567')).rejects.toThrow('pass phone_country_code');
    expect(shown(await preview('mary@example.com\ntom@example.com'))).toMatchObject({ 'People to add': '2 people' });
  });

  it.each([
    [{ people: [{ email: 'mary@example.com' }] }, 'Pass either audience_id or new_audience'], [{ audience_id: '900' }, 'Pass one of media_id, file_path or people'], [{ audience_id: '900', media_id: file.media_id }, 'A file needs expected_sha256'],
    [{ new_audience: { name: 'A', customer_file_source: 'USER_PROVIDED_ONLY' }, action: 'replace', ...file }, 'Use action add'],
  ])('checks the request %#', (payload, message) => { expect(() => setup().operation(payload)).toThrow(message); });

  it('publishes a schema that agents can read', () => {
    const schema = z.toJSONSchema(setup().tool.input, { io: 'input' }) as { properties: Record<string, { items?: { properties: Row } }> };
    expect(schema.properties.people!.items!.properties).toMatchObject({ email: { type: 'string' }, phone: { type: 'string', description: 'With country code' } });
  });
});
