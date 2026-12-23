import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext, type MediaLibrary } from '@adport/core';
import { afterEach, describe, expect, it } from 'vitest';
import { MicrosoftAdsClient } from '../src/client.js';
import { MicrosoftAdsProvider } from '../src/provider.js';
import { microsoftTools } from '../src/tools.js';

// Requests follow the Campaign Management v13 reference read on 2026-12-23. The answers to a new list, an upload, an
// unreadable entry, a taken name, an unknown ID and missing terms are those of a live test account from the same day.
type Row = Record<string, any>;
const ACCOUNT = '777', LIST = '100', dirs: string[] = [], sha = (value: string) => createHash('sha256').update(value).digest('hex');
const file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) }, microsoft = { customer_match_terms: 'accepted' }, people = [{ email: 'mary@example.com' }];
const list = (more: Row = {}): Row => ({ Id: LIST, Type: 'CustomerList', Scope: 'Account', ParentId: ACCOUNT, Name: 'Newsletter', MembershipDuration: -1, SearchSize: null, AudienceNetworkSize: null, CustomerShare: { OwnerCustomerId: '9001', CustomerAccountShares: [] }, ...more });
const partial = (ErrorCode: string, Code: number, Message: string, Index = 0) => ({ FieldPath: null, ErrorCode, Message, Code, Details: null, Index, Type: 'BatchError' });
const long = (length: number) => `email\n${Array.from({ length }, (_, index) => `p${index}@example.com`).join('\n')}`;
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const shown = (result: Row) => Object.fromEntries(result.preview.review.fields.map((field: Row) => [field.label, field.after]));

async function setup(options: { csv?: string; lists?: Row[]; answer?: (path: string, body: Row, uploads: number) => Response | undefined } = {}) {
  const calls: Array<{ path: string; body: Row; headers: Headers }> = [], dir = await mkdtemp(join(tmpdir(), 'adport-lists-')); dirs.push(dir);
  const provider = new MicrosoftAdsProvider(new MicrosoftAdsClient({ developerToken: 'd', clientId: 'c', refreshToken: 'r' }, undefined, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw));
    if (url.host === 'login.microsoftonline.com') return Response.json({ access_token: 'token', expires_in: 3600 });
    const path = url.pathname.replace(/^.*\/v13\//, ''), body = JSON.parse(String(init.body)) as Row;
    if (path === 'User/Query') return Response.json({ User: { Id: '1' } });
    if (path === 'Accounts/Search') return Response.json({ Accounts: [{ Id: ACCOUNT, ParentCustomerId: '9001' }] });
    calls.push({ path, body, headers: new Headers(init.headers) });
    const custom = options.answer?.(path, body, calls.filter(call => call.path === 'CustomerListUserData/Apply').length); if (custom) return custom;
    if (path === 'Audiences/QueryByIds') return Response.json({ Audiences: (options.lists ?? [list()]).filter(value => body.Type.split(', ').includes(value.Type)), PartialErrors: [] });
    return Response.json(path === 'Audiences' ? { AudienceIds: ['901'], PartialErrors: [] } : { PartialErrors: [] });
  }) as typeof fetch));
  const media = { read: async () => ({ bytes: new TextEncoder().encode(options.csv ?? '') }) } as unknown as MediaLibrary, engine = new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit')));
  const runtime = await createContext({ engine, media, providerModules: [{ provider, tools: microsoftTools(provider) }] });
  const preview = (input: Row) => runtime.registry.call('customer_list_upload', { provider: 'microsoft', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>;
  const stored = async () => (await Promise.all((await readdir(dir, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => readFile(join(entry.parentPath, entry.name), 'utf8')))).join('\n');
  return { preview, stored, sent: () => calls.filter(call => call.path !== 'Audiences/QueryByIds'), apply: async (input: Row) => preview({ ...input, pending_operation_id: (await preview(input)).pending_operation_id }) };
}

describe('Microsoft customer lists', () => {
  it('hashes the emails and sends them with the accepted terms', async () => {
    const own = await setup({ csv: 'Email;Phone\n Mary@Example.com ;+49170123\nmary@example.com;\nnot an email;\n' }), input = { audience_id: LIST, ...file, microsoft }, preview = await own.preview(input);
    expect(shown(preview)).toEqual({ 'People to add': '1 person', 'Matched by': 'Email', 'Left out': '1 listed twice, 1 without a usable email', 'Columns not used': 'Phone', 'Customer Match terms of Microsoft': 'You accept them for this account' });
    expect(preview.preview).toMatchObject({ serverValidated: false, notes: ['Microsoft cannot check a list in advance. It decides when you approve.'] });
    expect(own.sent()).toEqual([]);
    expect(await own.preview({ ...input, pending_operation_id: preview.pending_operation_id })).toMatchObject({ applied: true, result: { resourceIds: [LIST], details: { audience_id: LIST, people_sent: 1 }, warnings: [] } });
    expect(own.sent().map(({ path, body }) => ({ path, body }))).toEqual([{ path: 'CustomerListUserData/Apply', body: { CustomerListUserData: { AudienceId: LIST, ActionType: 'Add', CustomerListItemSubType: 'Email', CustomerListItems: [sha('mary@example.com')], AcceptCustomerMatchTerm: true } } }]);
    expect(Object.fromEntries(own.sent()[0]!.headers)).toMatchObject({ customeraccountid: ACCOUNT, customerid: '9001' });
    expect(await own.stored()).not.toMatch(/mary@/i);
  });

  it('asks the user before it accepts terms for them, and not to remove people', async () => {
    const own = await setup();
    for (const action of ['add', 'replace']) await expect(own.preview({ audience_id: LIST, people, action })).rejects.toThrow('Ask the user whether they accept them for this ad account (https://go.microsoft.com/fwlink/?linkid=2106709)');
    await expect(own.preview({ audience_id: LIST, people, microsoft: { customer_match_terms: true } })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const result = await own.apply({ audience_id: LIST, people, action: 'remove' });
    expect(result).toMatchObject({ applied: true });
    expect(own.sent().map(call => call.body.CustomerListUserData)).toEqual([{ AudienceId: LIST, ActionType: 'Remove', CustomerListItemSubType: 'Email', CustomerListItems: [sha('mary@example.com')] }]);
  });

  it('creates a list that keeps people until they are removed', async () => {
    const own = await setup(), result = await own.apply({ new_audience: { name: 'Customers 2026' }, people, microsoft });
    expect(shown(result)).toMatchObject({ 'New audience': 'Customers 2026', 'People stay in the audience': 'Until you remove them' });
    expect(result.preview.review.notices).toContain('Microsoft shows ads to a list once it matches at least 300 people. This one is shorter.');
    expect(own.sent().map(call => call.body)).toEqual([
      { Audiences: [{ Type: 'CustomerList', Scope: 'Account', ParentId: ACCOUNT, Name: 'Customers 2026', MembershipDuration: -1 }] },
      { CustomerListUserData: expect.objectContaining({ AudienceId: '901', ActionType: 'Add' }) },
    ]);
  });

  it('replaces with the first request and adds the rest', async () => {
    const own = await setup({ csv: long(2500) });
    expect(await own.apply({ audience_id: LIST, ...file, action: 'replace', microsoft })).toMatchObject({ result: { details: { people_sent: 2500 } } });
    expect(own.sent().map(({ body: { CustomerListUserData: data } }) => [data.ActionType, data.CustomerListItems.length])).toEqual([['Replace', 1000], ['Add', 1000], ['Add', 500]]);
  });

  it.each([
    [list({ Type: 'RemarketingList' }), 'People can only be added to a customer list'], [list({ Scope: 'Customer', ParentId: '9001' }), 'Other ad accounts use this customer list too'],
    [list({ CustomerShare: { CustomerAccountShares: [{ AccountId: '888' }] } }), 'Other ad accounts use this customer list too'], [list({ Id: '101' }), 'no audience with this ID'],
  ])('refuses an audience it cannot fill %#', async (audience, message) => {
    const own = await setup({ lists: [audience] });
    await expect(own.preview({ audience_id: LIST, people, microsoft })).rejects.toThrow(message);
  });

  it('explains an ID and a name that Microsoft refuses', async () => {
    const unknown = await setup({ answer: path => path === 'Audiences/QueryByIds' ? Response.json({ Audiences: [null], PartialErrors: [partial('InvalidAudienceId', 4835, 'The audience ID is invalid.')] }) : undefined });
    await expect(unknown.preview({ audience_id: LIST, people, microsoft })).rejects.toThrow('This ad account has no audience with this ID.');
    const taken = await setup(), used = { new_audience: { name: 'newsletter' }, people, microsoft };
    await expect(taken.preview(used)).rejects.toThrow('Choose another name, or add the people to it with audience_id 100.');
    const late = await setup({ lists: [], answer: path => path === 'Audiences' ? Response.json({ AudienceIds: [null], PartialErrors: [partial('DuplicateAudienceName', 4853, 'Audience name is duplicate.')] }) : undefined });
    await expect(late.apply(used)).rejects.toThrow('This ad account already has an audience with this name. Choose another name.');
  });

  it('says how long an existing list keeps people', async () => {
    const own = await setup({ lists: [list({ MembershipDuration: 30, SearchSize: '4000' })] }), notice = 'This audience is set to keep people for 30 days. Upload them again before that if they should stay.';
    const replace = await own.preview({ audience_id: LIST, people, action: 'replace', microsoft });
    expect(replace.preview.review.notices).toContain(notice);
    expect(shown(replace)).toMatchObject({ 'In the audience now': 'About 4,000 on Microsoft Search' });
    expect((await own.preview({ audience_id: LIST, people, action: 'remove' })).preview.review.notices).not.toContain(notice);
  });

  it('counts entries that Microsoft cannot read', async () => {
    const own = await setup({ csv: long(3), answer: path => path === 'CustomerListUserData/Apply' ? Response.json({ PartialErrors: [partial('InvalidValue', 4407, 'Value is invalid.', 1)] }) : undefined });
    expect(await own.apply({ audience_id: LIST, ...file, microsoft })).toMatchObject({ applied: true, result: { details: { people_sent: 3, entries_not_read: 1 }, warnings: ['Microsoft could not read 1 of the entries.'] } });
  });

  it('says how far an interrupted upload came', async () => {
    const terms = Response.json({ OperationErrors: [{ Code: 8003, ErrorCode: 'CustomerListTermsAndConditionsNotAccepted', Message: "The Customer Match 'Terms And Conditions' have not been accepted." }], Type: 'ApiFaultDetail' }, { status: 400 });
    const refused = await setup({ answer: path => path === 'CustomerListUserData/Apply' ? terms.clone() : undefined });
    await expect(refused.apply({ audience_id: LIST, people, action: 'remove' })).rejects.toThrow(/none of the people: Microsoft wants its Customer Match terms accepted for every change/);
    const broken = await setup({ csv: long(1500), answer: (path, _body, uploads) => path === 'CustomerListUserData/Apply' && uploads === 2 ? Response.json({ PartialErrors: [partial('InternalError', 0, 'Try again later.')] }) : undefined });
    await expect(broken.apply({ new_audience: { name: 'Customers 2026' }, ...file, microsoft })).rejects.toMatchObject({ message: expect.stringMatching(/took 1,000 of 1,500 entries, then stopped.*Try again later.*audience_id 901/s), details: { resourceIds: ['901'], entries_sent: 1000 } });
  });
});
