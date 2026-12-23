import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext, type MediaLibrary } from '@adport/core';
import { afterEach, describe, expect, it } from 'vitest';
import { GOOGLE_DATA_MANAGER_SCOPE, GoogleAdsRestClient } from '../src/client.js';
import { GoogleAdsProvider } from '../src/provider.js';
import { googleTools } from '../src/tools.js';

// Requests and answers follow the Data Manager API v1 references and Customer Match guides read on 2026-12-23.
// The fields of user_list were read from a live account the same day. No live account took a list yet, so every upload here is simulated.
type Row = Record<string, any>;
const ACCOUNT = '1234567890', MANAGER = '9999999999', LIST = '777', CLOCK = 'Wed, 23 Dec 2026 10:00:00 GMT';
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) }, google = { customer_match_terms: 'accepted', consent: 'granted' }, dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const shown = (result: Row) => Object.fromEntries(result.preview.review.fields.map((field: Row) => [field.label, field.after]));
const refused = (reason: string, status = 403) => Response.json({ error: { status: 'PERMISSION_DENIED', message: 'kim@example.com', details: [{ reason }] } }, { status });

async function setup(options: { csv?: string; list?: Row | null; scope?: string; answer?: (path: string, body: Row, writes: number) => Response | undefined } = {}) {
  const calls: Array<{ path: string; body: Row; login?: string | null }> = [], dir = await mkdtemp(join(tmpdir(), 'adport-lists-')); dirs.push(dir);
  const provider = new GoogleAdsProvider(new GoogleAdsRestClient({ clientId: 'c', clientSecret: 's', refreshToken: 'r', loginCustomerId: MANAGER }, 'v25', (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), body = typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) as Row : {};
    if (url.host === 'oauth2.googleapis.com') return Response.json({ access_token: 'token', expires_in: 3600, scope: options.scope ?? `https://www.googleapis.com/auth/adwords ${GOOGLE_DATA_MANAGER_SCOPE}` });
    if (url.host === 'googleads.googleapis.com') return Response.json({ results: options.list === null ? [] : [{ userList: { id: LIST, name: 'Newsletter', type: 'CRM_BASED', readOnly: false, membershipStatus: 'OPEN', accountUserListStatus: 'ENABLED', sizeForSearch: '4000', crmBasedUserList: { uploadKeyType: 'CONTACT_INFO' }, ...options.list } }] });
    const path = `${url.pathname.replace('/v1/', '')}${url.search}`, dry = body.validateOnly === true || url.search.includes('validateOnly=true');
    calls.push({ path, body, login: new Headers(init.headers).get('login-account') });
    return options.answer?.(path, body, calls.filter(call => call.body.validateOnly === false).length) ?? Response.json(dry ? {} : path.endsWith('/userLists') ? { name: 'x', id: '901' } : { requestId: `request-${calls.length}` }, { headers: { date: CLOCK } });
  }) as typeof fetch));
  const media = { read: async () => ({ bytes: new TextEncoder().encode(options.csv ?? '') }) } as unknown as MediaLibrary, engine = new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit')));
  const runtime = await createContext({ engine, media, providerModules: [{ provider, tools: googleTools(provider) }] });
  const preview = (input: Row) => runtime.registry.call('customer_list_upload', { provider: 'google', account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>;
  const stored = async () => (await Promise.all((await readdir(dir, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => readFile(join(entry.parentPath, entry.name), 'utf8')))).join('\n');
  return {
    calls, stored, preview, apply: async (input: Row) => preview({ ...input, pending_operation_id: (await preview(input)).pending_operation_id }), sent: () => calls.filter(call => call.body.validateOnly !== true && !call.path.includes('validateOnly=true')),
    audiences: (input: Row) => runtime.registry.call('google_audiences', { account_id: ACCOUNT, ...input }, runtime.ctx) as Promise<Row>,
  };
}
const people = [{ email: 'mary@example.com' }], long = (length: number) => `email\n${Array.from({ length }, (_, index) => `p${index}@example.com`).join('\n')}`;
const destinations = [{ operatingAccount: { accountType: 'GOOGLE_ADS', accountId: ACCOUNT }, loginAccount: { accountType: 'GOOGLE_ADS', accountId: MANAGER }, productDestinationId: LIST }];

describe('Google customer lists', () => {
  it('sends each person in the form Google hashes, with both answers of the user', async () => {
    const own = await setup({ csv: "email;phone;first name;last name;zip;country\nMary.Miller+shop@gmail.com;0170 1234567;Mary  Ann;O'Neill-Smith;10115;DE\n" }), input = { audience_id: LIST, ...file, phone_country_code: '49', google }, preview = await own.preview(input);
    expect(shown(preview)).toEqual({ 'People to add': '1 person', 'Matched by': 'Email, phone, first name, last name, postal code, country', Consent: 'Everyone agreed to ads with their data', 'Customer Match policy of Google': 'You accept it for this account' });
    expect(preview.preview.notes).toEqual(['Google checked your access and the audience, but not the people in the list.']);
    // The check needs a member, so it uses nobody's address and leaves the user's data out.
    expect(own.calls).toEqual([{ path: 'audienceMembers:remove', login: null, body: { destinations, audienceMembers: [{ compositeData: { userData: { userIdentifiers: [{ emailAddress: '0'.repeat(64) }] } } }], encoding: 'HEX', validateOnly: true } }]);
    const result = await own.preview({ ...input, pending_operation_id: preview.pending_operation_id });
    expect(result).toMatchObject({ applied: true, result: { resourceIds: [LIST], details: { audience_id: LIST, people_sent: 1, upload_receipt: expect.any(String) } } });
    expect(own.sent()).toEqual([{ path: 'audienceMembers:ingest', login: null, body: {
      destinations, encoding: 'HEX', validateOnly: false, consent: { adUserData: 'CONSENT_GRANTED', adPersonalization: 'CONSENT_GRANTED' }, termsOfService: { customerMatchTermsOfServiceStatus: 'ACCEPTED' },
      audienceMembers: [{ compositeData: { userData: { userIdentifiers: [{ emailAddress: sha('marymiller@gmail.com') }, { phoneNumber: sha('+491701234567') }, { address: { givenName: sha('mary ann'), familyName: sha('oneillsmith'), regionCode: 'DE', postalCode: '10115' } }] } } }],
    } }]);
    expect(await own.stored()).not.toMatch(/mary\.|1234567[^8]|O'Neill/i);
  });

  it('asks the user before it accepts terms or claims consent for them', async () => {
    const own = await setup();
    await expect(own.preview({ audience_id: LIST, people })).rejects.toThrow(/1\. Do they accept Google's Customer Match policy .*2\. Did everyone in the list agree/);
    await expect(own.preview({ audience_id: LIST, people, google: { ...google, customer_match_terms: 'no' } })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(own.calls).toEqual([]);
    const result = await own.apply({ audience_id: LIST, people, google: { ...google, consent: 'not_required' } });
    expect(shown(result)).toMatchObject({ Consent: 'Not required. Nobody lives in the EEA, the UK or Switzerland' });
    expect(own.sent()[0]!.body).not.toHaveProperty('consent');
  });

  it('removes people without either answer', async () => {
    const own = await setup(), result = await own.apply({ audience_id: LIST, action: 'remove', people });
    expect(shown(result)).toEqual({ 'People to remove': '1 person', 'In the audience now': 'About 4,000 on Google Search', 'Matched by': 'Email' });
    expect(own.sent()).toEqual([{ path: 'audienceMembers:remove', login: null, body: { destinations, audienceMembers: [{ compositeData: { userData: { userIdentifiers: [{ emailAddress: sha('mary@example.com') }] } } }], encoding: 'HEX', validateOnly: false } }]);
  });

  it('checks a new audience, then creates it and sends batches of 10,000', async () => {
    const own = await setup({ csv: long(10_001) }), result = await own.apply({ new_audience: { name: 'Customers' }, ...file, google }), path = `accountTypes/GOOGLE_ADS/accounts/${ACCOUNT}/userLists`;
    const list = { displayName: 'Customers', ingestedUserListInfo: { uploadKeyTypes: ['CONTACT_ID'], contactIdInfo: { dataSourceType: 'DATA_SOURCE_TYPE_FIRST_PARTY' } } }, login = `accountTypes/GOOGLE_ADS/accounts/${MANAGER}`;
    expect(own.calls[0]).toEqual({ path: `${path}?validateOnly=true`, body: list, login });
    expect(own.sent().map(call => [call.path, call.body.audienceMembers?.length])).toEqual([[path, undefined], ['audienceMembers:ingest', 10_000], ['audienceMembers:ingest', 1]]);
    expect(own.sent()[0]).toEqual({ path, body: list, login }); expect(own.sent()[1]!.body.destinations[0].productDestinationId).toBe('901');
    expect(result.result).toMatchObject({ resourceIds: ['901'], details: { people_sent: 10_001 } });
  });

  it('replaces a list by adding first and then removing everybody who was there before, on the clock of Google', async () => {
    const own = await setup({ csv: long(120) }), result = await own.apply({ audience_id: LIST, action: 'replace', ...file, google });
    expect(result.preview.review.notices).toContain('Google adds the new people first and then removes the others. The audience can be empty for a short time.');
    expect(own.sent().map(call => call.path)).toEqual(['audienceMembers:ingest', 'audienceMembers:removeAll']);
    expect(own.sent()[1]!.body).toEqual({ destinations, removeAsOfTime: '2026-12-23T10:00:00.000Z', validateOnly: false });
  });

  it('keeps the former people when a replacement stops, and says so', async () => {
    const own = await setup({ csv: long(120), answer: (path, body) => path === 'audienceMembers:removeAll' && !body.validateOnly ? refused('INTERNAL', 500) : undefined });
    await expect(own.apply({ audience_id: LIST, action: 'replace', ...file, google })).rejects.toThrow(/Google took 120 of 120 entries, then stopped: .*\n {2}The audience can still hold the people from before\. Send the whole list again\./);
  });

  it('leaves out names and addresses that Google cannot match', async () => {
    const own = await setup({ csv: 'email,first name,last name,country\nmary@example.com,Mary,Miller,US\n,John,Smith,US\n' }), result = await own.apply({ audience_id: LIST, ...file, google });
    expect(shown(result)).toMatchObject({ 'People to add': '1 person', 'Matched by': 'Email', 'Left out': '1 without a usable email or phone', 'Columns not used': 'first name, last name, country' });
    expect(own.sent()[0]!.body.audienceMembers).toEqual([{ compositeData: { userData: { userIdentifiers: [{ emailAddress: sha('mary@example.com') }] } } }]);
  });

  it.each([
    [{ list: { type: 'RULE_BASED' } }, 'This audience is built from other data'], [{ list: { readOnly: true } }, 'takes no contact data from this account'], [{ list: { crmBasedUserList: { uploadKeyType: 'CRM_ID' } } }, 'takes no contact data from this account'],
    [{ list: { membershipStatus: 'CLOSED' } }, 'It may be closed'], [{ list: null }, 'Google has no audience 777 in this account'], [{ scope: 'https://www.googleapis.com/auth/adwords' }, '"Enable conversions and customer lists"'],
    [{ answer: () => refused('SERVICE_DISABLED') }, 'The Data Manager API is not enabled'], [{ answer: () => refused('ACCESS_TOKEN_SCOPE_INSUFFICIENT') }, 'adport connect google --data-manager'], [{ answer: () => refused('SOMETHING_NEW') }, 'SOMETHING_NEW'],
  ] as Array<[Parameters<typeof setup>[0], string]>)('explains why a list cannot be used: %j', async (options, message) => {
    const own = await setup(options), failed = await own.preview({ audience_id: LIST, people, google }).catch((error: Error) => error) as Error;
    expect(failed.message).toContain(message); expect(failed.message).not.toContain('kim@example.com'); expect(own.sent()).toEqual([]);
  });

  it('shows what Google did with an upload, only for its own receipt', async () => {
    const answers: Row = {}, own = await setup({ csv: long(10_001), answer: path => path.startsWith('requestStatus') ? Response.json({ requestStatusPerDestination: [answers[new URLSearchParams(path.split('?')[1]).get('requestId')!]] }) : undefined });
    const { upload_receipt: receipt } = (await own.apply({ audience_id: LIST, ...file, google })).result.details, ids = own.calls.flatMap((call, index) => call.body.validateOnly === false ? [`request-${index + 1}`] : []);
    const read = (state: string, recordCount: string, range?: string, errorCounts?: Row[]) => ({ requestStatus: state, audienceMembersIngestionStatus: { compositeDataIngestionStatus: { recordCount, ...(range ? { uploadMatchRateRange: range } : {}) } }, ...(errorCounts ? { errorInfo: { errorCounts } } : {}) });
    Object.assign(answers, { [ids[0]!]: read('SUCCESS', '10000', 'MATCH_RATE_RANGE_51_TO_60'), [ids[1]!]: { requestStatus: 'PROCESSING' } });
    expect((await own.audiences({ upload_receipt: receipt })).upload).toEqual({ audience_id: LIST, status: 'processing', people_sent: 10_001, people_read: 10_000, match_rate: '51 to 60%', note: expect.stringContaining('Do not send the list again') });
    answers[ids[1]!] = read('PARTIAL_SUCCESS', '1', undefined, [{ recordCount: '1', reason: 'PROCESSING_ERROR_REASON_NO_CONSENT' }]);
    expect(await own.audiences({ upload_receipt: receipt })).toMatchObject({ audiences: [{ id: LIST, name: 'Newsletter', can_add_people: true }], upload: { status: 'partly failed', people_read: 10_001, problems: [{ people: 1, reason: 'no consent was sent for people in the EEA, the UK or Switzerland' }] } });
    answers[ids[0]!] = { requestStatus: 'FAILED' }; answers[ids[1]!] = { requestStatus: 'FAILED' };
    expect((await own.audiences({ upload_receipt: receipt })).upload).toMatchObject({ status: 'failed' });
    await expect(own.audiences({ upload_receipt: receipt, account_id: '1111111111' })).rejects.toThrow('belongs to another account');
    await expect(own.audiences({ upload_receipt: `x${receipt}` })).rejects.toThrow('invalid Data Manager receipt');
  });
});
