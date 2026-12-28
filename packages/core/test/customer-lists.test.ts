import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AdportError, AuditLog, CUSTOMER_LIST_PROVIDERS, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext, createToolRegistry, hashed, normalized, trackWriteRequest, type AdProvider, type CustomerListTarget, type CustomerListTransfer, type MediaLibrary } from '../src/index.js';

type Row = Record<string, any>;
const sha = (value: string) => createHash('sha256').update(value).digest('hex'), MARY = sha('mary@example.com'), JOHN = '62a14e44f765419d10fea99367361a727c12365e2520f32218d505ed9aa0f62f';
const file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) }, dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

async function setup({ csv = '', ...target }: Partial<CustomerListTarget> & { csv?: string } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'adport-lists-')); dirs.push(dir);
  const send = vi.fn(target.send ?? (async (transfer: CustomerListTransfer) => { transfer.progress.audienceId ??= 'new-1'; transfer.progress.sent = transfer.progress.total; }));
  const customerLists = vi.fn((): CustomerListTarget => ({ platform: 'Reddit', keys: ['email', 'phone', 'country'], plain: ['country'], actions: ['add', 'remove', 'replace'], audience: async () => ({ name: 'Newsletter', size: 'About 4,000' }), ...target, send }));
  const provider: AdProvider = { id: 'reddit', capabilities: () => ({ serverDryRun: false }), listAccounts: async () => [], report: async () => ({ rows: [] }), previewWrite: vi.fn(), applyWrite: vi.fn(), customerLists };
  const media = { read: async () => ({ bytes: new TextEncoder().encode(csv) }) } as unknown as MediaLibrary;
  const runtime = await createContext({ engine: new PolicyEngine(DEFAULT_POLICY, new PendingStore(join(dir, 'pending')), new AuditLog(join(dir, 'audit'))), media, providerModules: [{ provider, tools: [] }] });
  const call = (input: Row): Promise<Row> => runtime.registry.call('customer_list_upload', { provider: 'reddit', account_id: 'a1', ...input }, runtime.ctx) as Promise<Row>;
  const stored = async () => (await Promise.all((await readdir(dir, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => readFile(join(entry.parentPath, entry.name), 'utf8')))).join('\n');
  return { call, send, customerLists, stored, run: async (input: Row) => call({ ...input, pending_operation_id: (await call(input)).pending_operation_id }) };
}
const shown = (result: Row) => Object.fromEntries(result.preview.review.fields.map((field: Row) => [field.label, field.after]));

describe('customer data', () => {
  // Hashes come from Meta's customer information parameters, read on 2026-12-23.
  it('matches documented hashes and never hashes twice', () => {
    expect(hashed('email', ' John_Smith@gmail.com ')).toBe(JOHN);
    expect(hashed('phone', '+1 (650) 555-1212')).toBe('e323ec626319ca94ee8bff2e4c87cf613be6ea19919ed1364124e16807ab3176');
    expect(hashed('first_name', 'Mary')).toBe('6915771be1c5aa0c886870b6951b03d7eafc121fea0e80a5ea83beb7c449f4ec');
    expect(hashed('country', 'US')).toBe('79adb2a2fce5c6ba215fe5f27f532d4e7edbac4b6a5e09e1ef3a08084a904621');
    expect(hashed('email', JOHN.toUpperCase())).toBe(JOHN);
  });

  it.each([
    ['phone', '+49 (0)170 1234567', undefined, '491701234567'], ['phone', '0049 170 1234567', undefined, '491701234567'], ['phone', '0170 1234567', '49', '491701234567'], ['phone', '0170 1234567', undefined, undefined],
    ['phone', '49 170 1234567', '49', '491701234567'], ['phone', '4.917E+11', '49', undefined], ['phone', '(650) 555-1212', '1', '16505551212'],
    ['email', 'not an email', undefined, undefined], ['last_name', "O'Neill-Smith", undefined, 'oneillsmith'], ['first_name', 'Jörg', undefined, 'jörg'], ['city', 'New York', undefined, 'newyork'],
    ['zip', '94035-1234', undefined, '94035'], ['zip', 'SW1A 1AA', undefined, 'sw1a1aa'], ['country', 'Deutschland', undefined, 'de'], ['country', 'United Kingdom', undefined, 'gb'], ['country', 'France', undefined, 'fr'], ['country', 'Atlantis', undefined, undefined], ['external_id', ' Ab-12 ', undefined, 'Ab-12'],
    ['mobile_ad_id', 'AB1234CD-E123-12FA-A123-123456789012', undefined, 'ab1234cd-e123-12fa-a123-123456789012'], ['mobile_ad_id', '00000000-0000-0000-0000-000000000000', undefined, undefined], ['mobile_ad_id', 'ab1234cd', undefined, undefined],
    ['x_handle', '@Mary_1', undefined, 'mary_1'], ['x_handle', 'https://x.com/Mary_1/', undefined, 'mary_1'], ['x_handle', 'Mary Miller', undefined, undefined],
    ['company', ' Example  GmbH ', undefined, 'example gmbh'], ['job_title', 'Head of\tSales', undefined, 'head of sales'],
  ] as const)('prepares %s "%s"', (key, raw, code, result) => { expect(normalized(key, raw, code)).toBe(result); });

  it.each([
    // The leading zero is part of these numbers.
    ['06 1234 5678', '39', '390612345678'], ['+39 06 1234 5678', undefined, '390612345678'], ['391 234 5678', '39', '393912345678'], ['07 01 23 45 67', '225', '2250701234567'],
    // Prefixes that are only dialled inside the country.
    ['8 912 345-67-89', '7', '79123456789'], ['06 30 123 4567', '36', '36301234567'], ['30 123 4567', '36', '36301234567'], ['8 029 123 45 67', '375', '375291234567'],
    // The country code is there already.
    ['4512345678', '45', '4512345678'], ['4712345678', '47', '4712345678'], ['6591234567', '65', '6591234567'], ['85212345678', '852', '85212345678'], ['49301234567', '49', '49301234567'], ['38344123456', '383', '38344123456'], ['35227123456', '352', '35227123456'], ['38111123456', '381', '38111123456'], ['1 650 555 1212', '1', '16505551212'],
    // Here it only looks like it.
    ['45 12 34 56', '45', '4545123456'], ['(55) 99999-1234', '55', '5555999991234'],
    // This could be read either way.
    ['4930123456', '49', undefined],
    ['491701234567', undefined, '491701234567'], ['(650) 555-1212', undefined, undefined], ['212-555-0100', undefined, undefined],
  ] as const)('reads the phone number %s with country code %s', (raw, code, result) => { expect(normalized('phone', raw, code)).toBe(result); });
});

describe('customer_list_upload', () => {
  it('says when phone numbers in a file may have no country code', async () => {
    const own = await setup({ csv: `phone\n491701234567\n+491701234568\n0170 1234569\n${sha('491701234560')}` });
    expect((await own.call({ audience_id: '900', ...file })).preview.review.notices).toContain('1 phone number has no + or 00 in front. Adport reads the first digits as the country code. If it has none, pass phone_country_code.');
    expect(JSON.stringify(await own.call({ audience_id: '900', ...file, phone_country_code: '49' }))).not.toContain('in front');
  });

  it('reads an Excel export, shows what it found and sends hashes', async () => {
    const own = await setup({ csv: '﻿E-Mail;Telefon;Land;Filiale\r\nmary@example.com;0170 1234567;Deutschland;7\r\nMary@Example.com ;0170 1234567;DE;8\r\n;;DE;9\r\nkaputt;;;10\r\n' });
    const input = { audience_id: '900', ...file, phone_country_code: '49' }, preview = await own.call(input);
    expect(shown(preview)).toEqual({ 'People to add': '1 person', 'Matched by': 'Email, phone, country', 'Left out': '2 without a usable email or phone, 1 listed twice', 'Columns not used': 'Filiale' });
    expect(preview.preview).toMatchObject({ summary: 'Add 1 person to Reddit audience "Newsletter"', review: { title: 'Add people to audience', subject: 'Newsletter', provider: 'reddit', accountId: 'a1' } });
    expect(preview.preview.review.notices[0]).toBe('Adport hashes everything except the country before it goes to Reddit. You need the right to use it for ads.');
    expect(own.send).not.toHaveBeenCalled();
    await expect(own.call({ ...input, pending_operation_id: preview.pending_operation_id })).resolves.toMatchObject({ applied: true, result: { resourceIds: ['900'], details: { audience_id: '900', people_sent: 1 } } });
    expect(own.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'add', audienceId: '900', people: [{ email: MARY, phone: sha('491701234567'), country: 'de' }], keys: ['email', 'phone', 'country'] }));
    expect(`${JSON.stringify(preview)}${await own.stored()}`).not.toMatch(/mary@|1234567/i);
  });

  it('hashes a list passed directly before anything is stored, and the stored request still applies', async () => {
    const own = await setup(), input = { audience_id: '900', people: [{ email: 'mary@example.com', phone: '0170 1234567', country: 'Germany', city: 'Berlin' }], phone_country_code: '49' }, preview = await own.call(input), stored = await own.stored();
    expect(shown(preview)).toMatchObject({ 'Matched by': 'Email, phone, country' });
    expect(stored).toContain(MARY); expect(stored).not.toMatch(/mary@|1234567|Germany/);
    // The dashboard applies the stored payload, not the one the assistant sent.
    const people = [{ email: MARY, phone: sha('491701234567'), country: 'de', city: sha('berlin') }];
    await expect(own.call({ ...input, people, pending_operation_id: preview.pending_operation_id })).resolves.toMatchObject({ applied: true });
    await expect(own.call({ audience_id: '900', people: [{ phone: '0170 1234567' }] })).rejects.toThrow('Person 1, phone: Phone numbers need their country code');
  });

  it('uses the form each platform hashes', async () => {
    const own = await setup({ spell: (key, value, given) => key === 'phone' ? `+${value}` : given.toUpperCase() });
    await own.run({ audience_id: '900', people: [{ email: 'mary@example.com', phone: '+49 170 1234567' }] });
    expect(own.send.mock.calls[0]![0].people).toEqual([{ email: sha('MARY@EXAMPLE.COM'), phone: sha('+491701234567') }]);
  });

  it('keeps the kind of data most people have when a platform takes only one', async () => {
    const own = await setup({ oneKey: true, minimum: 100, csv: 'email,phone\nmary@example.com,+491701234567\ntom@example.com,\n,+491701234568\nanna@example.com,' }), preview = await own.call({ new_audience: { name: 'Customers' }, ...file });
    expect(shown(preview)).toEqual({ 'New audience': 'Customers', 'People to add': '3 people', 'Matched by': 'Email', 'Left out': '1 without a usable email', 'Columns not used': 'phone' });
    expect(preview.preview.review).toMatchObject({ kind: 'create', notices: expect.arrayContaining(['Reddit shows ads to a list once it matches at least 100 people. This one is shorter.']) });
  });

  it('only uses what the audience holds', async () => {
    const own = await setup({ audience: async () => ({ name: 'Phones', keys: ['phone'] }), csv: 'email,phone\nmary@example.com,+491701234567' });
    expect(shown(await own.call({ audience_id: '900', ...file }))).toMatchObject({ 'Matched by': 'Phone', 'Columns not used': 'email' });
    await expect(own.call({ audience_id: '900', people: [{ email: 'mary@example.com' }] })).rejects.toThrow('Nobody in the list can be used');
  });

  it('warns before it replaces a list and before it removes people', async () => {
    const own = await setup(), people = [{ email: 'mary@example.com' }], replace = await own.call({ audience_id: '900', action: 'replace', people });
    expect(replace.preview.review.notices[0]).toBe('Everyone who is not in this list is removed from the audience.');
    expect(shown(await own.call({ audience_id: '900', action: 'remove', people }))).toMatchObject({ 'People to remove': '1 person', 'In the audience now': 'About 4,000' });
    await expect((await setup({ actions: ['add', 'remove'] })).call({ audience_id: '900', action: 'replace', people })).rejects.toThrow('Reddit cannot replace a list in one step');
  });

  it('says how far it came when a platform stops', async () => {
    const people = [{ email: 'mary@example.com' }, { email: 'tom@example.com' }], stop = (audienceId?: string) => ({ send: async ({ progress }: CustomerListTransfer) => { progress.sent = audienceId ? 1 : 0; progress.audienceId ??= audienceId; throw new Error('secret'); } });
    await expect((await setup(stop('900'))).run({ audience_id: '900', people })).rejects.toThrow(/Reddit took 1 of 2 entries, then stopped: The connection to Reddit was interrupted\.\n {2}It is not known whether it took the next ones\. You can send the same list again\. Nobody is counted twice\./);
    await expect((await setup(stop('900'))).run({ audience_id: '900', action: 'replace', people })).rejects.toThrow('The audience now holds only the people sent so far.');
    await expect((await setup(stop('901'))).run({ new_audience: { name: 'Customers' }, people })).rejects.toThrow('with audience_id 901');
    await expect((await setup(stop())).run({ new_audience: { name: 'Customers' }, people })).rejects.toThrow('No new audience was confirmed.');
  });

  it.each([
    ['a lost answer', 'add', false, /^Reddit did not confirm the upload: The connection to Reddit was interrupted\.\n {2}The audience may already have changed\. You can send the same list again\./],
    ['a lost answer', 'replace', false, /^Reddit did not confirm the upload: .*\n {2}The audience may already hold only people from the new list\. Send the whole list again\./],
    ['a server error', 'replace', undefined, /^Reddit did not confirm the upload: HTTP 502\n {2}The audience may already hold only people from the new list\./],
    ['a refusal', 'replace', true, /^Reddit took none of the people: HTTP 400\n {2}You can send the same list again\./],
  ])('says what is known after %s to %s', async (_name, action, refused, message) => {
    const own = await setup({ send: async () => {
      const refuse = trackWriteRequest();
      if (refused === false) throw new Error('socket');
      if (refused) refuse([]);
      throw new AdportError('PROVIDER_ERROR', refused ? 'HTTP 400' : 'HTTP 502');
    } });
    await expect(own.run({ audience_id: '900', action, people: [{ email: 'mary@example.com' }] })).rejects.toThrow(message);
  });

  it('shows what a platform adds to the preview and to the result', async () => {
    const check = vi.fn(async () => ({ fields: [{ label: 'Consent', after: 'Given' }], notices: ['The audience can be empty for a short time.'] }));
    const own = await setup({ checked: 'Reddit checked the audience.', check, send: async ({ progress }) => { Object.assign(progress, { sent: 1, details: { upload_receipt: 'r-1' }, warnings: ['Reddit noted: slow.'] }); } }), input = { audience_id: '900', people: [{ email: 'mary@example.com' }] }, preview = await own.call(input);
    expect(shown(preview)).toMatchObject({ Consent: 'Given' }); expect(preview.preview.review.notices).toContain('The audience can be empty for a short time.'); expect(preview.preview.notes).toEqual(['Reddit checked the audience.']);
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ action: 'add', audience_id: '900' }));
    await expect(own.run(input)).resolves.toMatchObject({ result: { details: { upload_receipt: 'r-1' }, warnings: ['Reddit noted: slow.'] } });
    const none = await setup({ check: () => { throw new Error('Ask the user first.'); } }); await expect(none.call(input)).rejects.toThrow('Ask the user first.');
  });

  it('leaves out data a platform cannot use on its own', async () => {
    const own = await setup({ usable: ({ country: _country, ...person }) => person, csv: 'email,country\nmary@example.com,DE\n,DE' }), preview = await own.call({ audience_id: '900', ...file });
    expect(shown(preview)).toEqual({ 'People to add': '1 person', 'Matched by': 'Email', 'Left out': '1 without a usable email or phone', 'Columns not used': 'country' });
  });

  it('matches a name with its company only where a platform knows companies', async () => {
    const csv = 'Vorname;Nachname;Firma;Position\nMary;Smith;Example GmbH;CEO\nTom;Sawyer;;', keys = ['email', 'first_name', 'last_name', 'company', 'job_title'] as const, own = await setup({ csv, keys, plain: keys.slice(1) }), preview = await own.call({ audience_id: '900', ...file });
    expect(shown(preview)).toEqual({ 'People to add': '1 person', 'Matched by': 'First name, last name, company, job title', 'Left out': '1 without a usable email or name with company' });
    await expect((await setup({ csv })).call({ audience_id: '900', ...file })).rejects.toThrow('It has: Vorname, Nachname, Firma, Position.');
  });

  it('knows when a replacement keeps the former people until the end', async () => {
    const own = await setup({ send: async ({ progress }) => { Object.assign(progress, { sent: 1, kept: true }); throw new Error('stop'); } });
    await expect(own.run({ audience_id: '900', action: 'replace', people: [{ email: 'mary@example.com' }] })).rejects.toThrow('The audience can still hold the people from before. Send the whole list again.');
  });

  it('reports entries the platform did not take', async () => {
    const own = await setup({ send: async ({ progress }) => { Object.assign(progress, { sent: 2, received: 1, unusable: 1 }); } });
    await expect(own.run({ audience_id: '900', people: [{ email: 'mary@example.com' }, { email: 'tom@example.com' }] })).resolves.toMatchObject({ result: { details: { people_sent: 2, entries_received: 1, entries_not_read: 1 }, warnings: ['Reddit could not read 1 of the entries.', 'Reddit confirmed 1 of 2 entries.'] } });
  });

  it.each([
    ['mary@example.com,Mary,Miller', {}], ['mary@example.com,Mary,Miller', { columns: { email: 'Email' } }], ['Mary,+49 170 1234567', {}], ['+49 170 1234567', {}],
    [`Mary,${MARY}`, {}], ['ab1234cd-e123-12fa-a123-123456789012,DE', {}],
  ])('does not repeat the first person of a file without a header row: %s %o', async (csv, more) => {
    await expect((await setup({ csv })).call({ audience_id: '900', ...file, ...more })).rejects.toThrow(/^The first row of the file contains data\. Add a header row that names each column, such as Email or Date\.$/);
  });

  it('explains a file it cannot use', async () => {
    const preview = async (csv: string, more: Row = {}) => (await setup({ csv })).call({ audience_id: '900', ...file, ...more });
    await expect(preview('Name;Contact\nMary;mary@example.com')).rejects.toThrow('It has: Name, Contact.');
    expect(shown(await preview('Name;Contact\nMary;mary@example.com', { columns: { email: 'Contact' } }))).toMatchObject({ 'Matched by': 'Email', 'Columns not used': 'Name' });
    await expect(preview('Name\nMary', { columns: { email: 'Mail' } })).rejects.toThrow('The file has no column "Mail"');
    await expect(preview('Handle\nmary', { columns: { x_handle: 'Handle' } })).rejects.toThrow('Reddit does not match people by X username.');
    await expect(preview('phone\n0170 1234567')).rejects.toThrow('pass phone_country_code');
    expect(shown(await preview('mary@example.com\ntom@example.com'))).toMatchObject({ 'People to add': '2 people' });
  });

  it.each([
    [{ people: [{ email: 'mary@example.com' }] }, 'Pass either audience_id or new_audience'], [{ audience_id: '900' }, 'Pass one of media_id, file_path or people'], [{ audience_id: '900', media_id: file.media_id }, 'A file needs expected_sha256'],
    [{ new_audience: { name: 'A' }, action: 'replace', ...file }, 'Use action add'], [{ audience_id: '900', limited_data_use: true, ...file }, 'no Limited Data Use setting'],
    [{ audience_id: '900', google: { customer_match_terms: 'accepted', consent: 'granted' }, ...file }, 'google is for Google only'],
    [{ audience_id: '900', microsoft: { customer_match_terms: 'accepted' }, ...file }, 'microsoft is for Microsoft only'],
  ])('checks the request %#', async (input, message) => {
    const error = await (await setup()).call(input).catch((caught: AdportError) => caught) as AdportError;
    expect(`${error.message} ${JSON.stringify(error.details)}`).toContain(message);
  });

  it('is offered for connected platforms that support it', async () => {
    const own = await setup(); await own.call({ audience_id: '900', people: [{ email: 'mary@example.com' }] });
    expect(own.customerLists).toHaveBeenCalledWith('a1');
    expect(createToolRegistry().list().some(tool => tool.name === 'customer_list_upload')).toBe(false);
    const tool = createToolRegistry({ customerListProviders: CUSTOMER_LIST_PROVIDERS }).list().find(item => item.name === 'customer_list_upload')!;
    expect(tool).toMatchObject({ sensitiveInputs: ['people'], sourceProviders: CUSTOMER_LIST_PROVIDERS });
    const schema = z.toJSONSchema(tool.input, { io: 'input' }) as Row;
    expect(schema.properties.provider.enum).toEqual([...CUSTOMER_LIST_PROVIDERS]);
    expect(schema.properties.people.items.properties).toMatchObject({ email: { type: 'string' }, phone: { type: 'string', description: 'With country code' } });
  });
});
