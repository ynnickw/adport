import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext, type MediaLibrary } from '@adport/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LINKEDIN_INTROSPECTION_URL, LinkedInAdsClient } from '../src/client.js';
import { LinkedInAdsProvider } from '../src/provider.js';
import { linkedinTools } from '../src/tools.js';

vi.mock('node:timers/promises', () => ({ setTimeout: async () => undefined }));

// Requests and answers follow DMP Segments, DMP Segment Users and the Matched Audiences FAQ of Marketing 202608, read on
// 2026-12-24. LinkedIn gives the permission only after a review, so every answer here is simulated.
type Row = Record<string, any>;
const ACCOUNT = '551000001', LIST = '11204', dirs: string[] = [], sha = (value: string) => createHash('sha256').update(value).digest('hex');
const file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) }, people = [{ email: 'mary@example.com' }];
const list = (more: Row = {}, destination: Row = {}): Row => ({ id: Number(LIST), name: 'Newsletter', account: `urn:li:sponsoredAccount:${ACCOUNT}`, type: 'USER', sourcePlatform: 'DIRECT_API', destinations: [{ destination: 'LINKEDIN', status: 'READY', destinationSegmentId: 'urn:li:adSegment:848336', audienceSize: 1200, ...destination }], ...more });
const long = (length: number) => `email\n${Array.from({ length }, (_, index) => `p${index}@example.com`).join('\n')}`;
const denied = Response.json({ status: 403, code: 'ACCESS_DENIED', message: 'Not enough permissions to access: partnerApiDmpSegments.FINDER-account.20260801' }, { status: 403 });
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const shown = (result: Row) => Object.fromEntries(result.preview.review.fields.map((field: Row) => [field.label, field.after]));

async function setup(options: { csv?: string; list?: Row; total?: number; scope?: string; answer?: (path: string, uploads: number, method: string) => Response | undefined } = {}) {
  const calls: Array<{ method: string; path: string; body?: Row; headers: Headers }> = [], dir = await mkdtemp(join(tmpdir(), 'adport-lists-')); dirs.push(dir);
  const client = new LinkedInAdsClient({ accessToken: 'token', ...(options.scope ? { clientId: 'app', clientSecret: 'secret' } : {}) }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    if (String(raw) === LINKEDIN_INTROSPECTION_URL) return Response.json({ active: true, scope: options.scope });
    const path = new URL(String(raw)).pathname.replace('/rest/', ''), method = init.method!;
    calls.push({ method, path, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}), headers: new Headers(init.headers) });
    const custom = options.answer?.(path, calls.filter(call => call.path.endsWith('/users')).length, method); if (custom) return custom;
    if (path === 'dmpSegments' && method === 'GET') return Response.json({ elements: [list()], paging: { start: 0, count: 1, total: options.total ?? 1 } });
    if (path === `dmpSegments/${LIST}`) return Response.json(options.list ?? list());
    if (path === 'dmpSegments') return new Response(null, { status: 201, headers: { 'x-restli-id': '901' } });
    if (path.endsWith('/users')) return Response.json({ elements: calls.at(-1)!.body!.elements.map(() => ({ status: 201 })) });
    throw new Error(`Unexpected call ${method} ${path}`);
  }) as typeof fetch);
  const provider = new LinkedInAdsProvider(client), media = { read: async () => ({ bytes: new TextEncoder().encode(options.csv ?? '') }) } as unknown as MediaLibrary, engine = new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit')));
  const runtime = await createContext({ engine, media, providerModules: [{ provider, tools: linkedinTools(provider) }] });
  const preview = (input: Row) => runtime.registry.call('customer_list_upload', { provider: 'linkedin', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>;
  const stored = async () => (await Promise.all((await readdir(dir, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => readFile(join(entry.parentPath, entry.name), 'utf8')))).join('\n');
  return { preview, stored, writes: () => calls.filter(call => call.method !== 'GET'), apply: async (input: Row) => preview({ ...input, pending_operation_id: (await preview(input)).pending_operation_id }) };
}

describe('LinkedIn customer lists', () => {
  it('hashes emails and sends names and work readable, as LinkedIn wants them', async () => {
    const csv = 'E-Mail;Vorname;Nachname;Firma;Position;Land;Telefon\n Mary@Example.com ;Mary; Smith ;Example  GmbH;Head of Sales;de;+49170123\n;Jörg;Müller;Beispiel AG;;;\n;Tom;Sawyer;;;;\ntom@example.com;Tom;;Example GmbH;;;\n';
    const own = await setup({ csv }), input = { audience_id: LIST, ...file }, preview = await own.preview(input);
    expect(shown(preview)).toMatchObject({ 'People to add': '3 people', 'Matched by': 'Email, first name, last name, company, job title, country', 'Left out': '1 without a usable email or name with company', 'Columns not used': 'Telefon' });
    expect(preview.preview.review.notices.join(' ')).toContain('Adport hashes everything except the first name, last name, company, job title or country before it goes to LinkedIn.');
    expect(own.writes()).toEqual([]);
    await expect(own.preview({ ...input, pending_operation_id: preview.pending_operation_id })).resolves.toMatchObject({ applied: true, result: { resourceIds: [LIST], details: { audience_id: LIST, people_sent: 3 } } });
    expect(own.writes().map(({ path, body }) => ({ path, body }))).toEqual([{ path: `dmpSegments/${LIST}/users`, body: { elements: [
      { action: 'ADD', userIds: [{ idType: 'SHA256_EMAIL', idValue: sha('mary@example.com') }], firstName: 'Mary', lastName: 'Smith', title: 'Head of Sales', company: 'Example GmbH', country: 'DE' },
      { action: 'ADD', firstName: 'Jörg', lastName: 'Müller', company: 'Beispiel AG' },
      { action: 'ADD', userIds: [{ idType: 'SHA256_EMAIL', idValue: sha('tom@example.com') }], company: 'Example GmbH' },
    ] } }]);
    expect(Object.fromEntries(own.writes()[0]!.headers)).toMatchObject({ 'x-restli-method': 'BATCH_CREATE', 'linkedin-version': '202608', 'x-restli-protocol-version': '2.0.0' });
    expect(await own.stored()).not.toMatch(/mary@|smith|Müller|Beispiel/i);
  });

  it('creates an audience and fills it, 5,000 people at a time', async () => {
    const own = await setup({ csv: long(5001) }), result = await own.apply({ new_audience: { name: 'Customers 2026' }, ...file });
    expect(shown(result)).toMatchObject({ 'New audience': 'Customers 2026', 'People stay in the audience': 'Until no campaign has used it for 90 days' });
    expect(result).toMatchObject({ applied: true, result: { resourceIds: ['901'], details: { audience_id: '901', people_sent: 5001 } } });
    expect(own.writes()[0]).toMatchObject({ path: 'dmpSegments', body: { name: 'Customers 2026', account: `urn:li:sponsoredAccount:${ACCOUNT}`, type: 'USER', sourcePlatform: 'DIRECT_API', destinations: [{ destination: 'LINKEDIN' }] } });
    expect(own.writes().slice(1).map(({ path, body }) => [path, body!.elements.length])).toEqual([['dmpSegments/901/users', 5000], ['dmpSegments/901/users', 1]]);
  });

  it('removes people and warns about a short list', async () => {
    const own = await setup();
    const result = await own.apply({ audience_id: LIST, people, action: 'remove' });
    expect(shown(result)).toMatchObject({ 'In the audience now': 'About 1,200 people' });
    expect(own.writes()[0]!.body).toEqual({ elements: [{ action: 'REMOVE', userIds: [{ idType: 'SHA256_EMAIL', idValue: sha('mary@example.com') }] }] });
    expect((await own.preview({ new_audience: { name: 'Few' }, people })).preview.review.notices).toContain('LinkedIn shows ads to a list once it matches at least 300 people. This one is shorter.');
    await expect(own.preview({ audience_id: LIST, people, action: 'replace' })).rejects.toThrow(/replace/);
  });

  it.each([
    [list({ sourcePlatform: 'LIST_UPLOAD', type: 'USER_LIST_UPLOAD' }), 'made from a file in LinkedIn Campaign Manager'], [list({ type: 'COMPANY' }), 'People can only be added to a customer list'],
    [list({ account: 'urn:li:sponsoredAccount:5' }), 'no audience with this ID'],
  ])('refuses an audience it cannot fill %#', async (value, message) => {
    const own = await setup({ list: value });
    await expect(own.preview({ audience_id: LIST, people })).rejects.toThrow(message);
  });

  it('explains an unknown ID and an audience whose people are gone', async () => {
    const unknown = await setup({ answer: path => path === `dmpSegments/${LIST}` ? Response.json({ status: 404, message: 'Not found' }, { status: 404 }) : undefined });
    await expect(unknown.preview({ audience_id: LIST, people })).rejects.toThrow('no audience with this ID');
    await expect(unknown.preview({ audience_id: 'urn:li:adSegment:1', people })).rejects.toThrow('no audience with this ID');
    const expired = await setup({ list: list({}, { status: 'EXPIRED', audienceSize: undefined }) });
    expect((await expired.preview({ audience_id: LIST, people })).preview.review.notices.join(' ')).toContain('LinkedIn has deleted the people in this audience');
  });

  it('says before the approval that a permission is missing', async () => {
    // Seen in a live account on 2026-12-24: LinkedIn lets a connection with rw_ads alone read dmpSegments.
    for (const options of [{ scope: 'rw_ads,r_ads_reporting' }, { answer: () => denied.clone() }]) {
      const own = await setup(options);
      for (const target of [{ new_audience: { name: 'Customers' } }, { audience_id: LIST }, { audience_id: LIST, action: 'remove' }]) await expect(own.preview({ ...target, people })).rejects.toMatchObject({ code: 'NOT_CONNECTED', message: expect.stringContaining('no permission for customer lists (rw_dmp_segments)'), details: { missing_permission: 'rw_dmp_segments' } });
      expect(own.writes()).toEqual([]);
    }
    await expect((await setup({ scope: 'rw_ads,rw_dmp_segments' })).preview({ audience_id: LIST, people })).resolves.toMatchObject({ applied: false });
  });

  it('explains a full account before and after the approval', async () => {
    const input = { new_audience: { name: 'One more' }, people }, message = 'already has 1,000 audiences';
    await expect((await setup({ total: 1000 })).preview(input)).rejects.toThrow(message);
    const late = await setup({ answer: (path, _uploads, method) => path === 'dmpSegments' && method === 'POST' ? Response.json({ code: 'SEGMENT_LIMIT_EXCEEDED', message: 'Account has reached the maximum limit of 1000 segments.', status: 429 }, { status: 429 }) : undefined });
    await expect(late.apply(input)).rejects.toThrow(message);
  });

  it('counts people that LinkedIn cannot read and says how far an interrupted upload came', async () => {
    const partial = await setup({ csv: long(3), answer: path => path.endsWith('/users') ? Response.json({ elements: [{ status: 201 }, { status: 400, error: { status: 400, message: 'Validation failed' } }, { status: 201 }] }) : undefined });
    await expect(partial.apply({ audience_id: LIST, ...file })).resolves.toMatchObject({ result: { details: { people_sent: 3, entries_not_read: 1 }, warnings: ['LinkedIn could not read 1 of the entries.'] } });
    const broken = await setup({ csv: long(5001), answer: (path, uploads) => path.endsWith('/users') && uploads === 2 ? Response.json({ status: 500, message: 'Internal error' }, { status: 500 }) : undefined });
    await expect(broken.apply({ new_audience: { name: 'Customers' }, ...file })).rejects.toMatchObject({ message: expect.stringMatching(/took 5,000 of 5,001 entries, then stopped.*audience_id 901/s), details: { resourceIds: ['901'], entries_sent: 5000 } });
  });
});
