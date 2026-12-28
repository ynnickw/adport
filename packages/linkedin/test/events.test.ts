import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaResolver, WriteOperation, WritePreview } from '@adport/core';
import { LinkedInAdsClient, LINKEDIN_INTROSPECTION_URL } from '../src/client.js';
import { LinkedInAdsProvider } from '../src/provider.js';
import { linkedinTools } from '../src/tools.js';

// Requests, limits and answers follow LinkedIn's Conversions API guide, schema, custom identifiers and token introspection, read
// on 2026-12-24. LinkedIn has no dry run and gives the permission only after a review, so every answer to a write is simulated.
type Row = Record<string, any>;
const ACCOUNT = '551000001', RULE = '1001', guard = { forcePausedCreation: true }, sha = (value: string) => createHash('sha256').update(value).digest('hex');
const file = { media_id: '7b1f8f0e-0a4e-4a5e-9d57-0c1f4f0f7a11', expected_sha256: 'a'.repeat(64) };
const rule = { id: Number(RULE), account: `urn:li:sponsoredAccount:${ACCOUNT}`, name: 'Qualified leads', type: 'QUALIFIED_LEAD', enabled: true, conversionMethod: 'CONVERSIONS_API', attributionType: 'LAST_TOUCH_BY_CAMPAIGN', postClickAttributionWindowSize: 30, viewThroughAttributionWindowSize: 7, campaigns: ['urn:li:sponsoredCampaign:2001'], associatedCampaigns: [{ campaign: 'urn:li:sponsoredCampaign:2001', conversion: `urn:lla:llaPartnerConversion:${RULE}`, associatedAt: 1700000000000 }], lastModified: 1700000000000, valueType: 'DYNAMIC' };
// LinkedIn's own example for the phone number.
const PHONE = 'e323ec626319ca94ee8bff2e4c87cf613be6ea19919ed1364124e16807ab3176';
const call = { event_time: '2026-12-22T14:30:00+01:00', customer: { phone: '+1 (650) 555-1212' }, value: 1250, currency: 'eur' };

function setup(options: { csv?: string; rule?: Row; scopes?: unknown; answers?: Array<Response | Error> } = {}) {
  const calls: Array<{ method: string; path: string; body: Row; headers: Headers }> = [], introspections: string[] = [], answers = [...options.answers ?? []];
  const media = { read: async () => ({ bytes: new TextEncoder().encode(options.csv ?? '') }) } as unknown as MediaResolver;
  const provider = new LinkedInAdsProvider(new LinkedInAdsClient({ accessToken: 'token', ...(options.scopes ? { clientId: 'app', clientSecret: 'secret' } : {}) }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    if (String(raw) === LINKEDIN_INTROSPECTION_URL) { introspections.push(String(init.body)); return options.scopes instanceof Response ? options.scopes : Response.json(options.scopes); }
    const path = new URL(String(raw)).pathname.replace('/rest/', '');
    calls.push({ method: init.method!, path, body: init.body ? JSON.parse(String(init.body)) : {}, headers: new Headers(init.headers) });
    if (path === `adAccounts/${ACCOUNT}`) return Response.json({ id: Number(ACCOUNT), name: 'Advertiser', currency: 'EUR', status: 'ACTIVE' });
    if (path === `conversions/${RULE}`) return Response.json({ ...rule, ...options.rule });
    if (path === 'conversionEvents') { const answer = answers.shift(); if (answer instanceof Error) throw answer; return answer ?? new Response(null, { status: 201 }); }
    throw new Error(`Unexpected call ${init.method} ${path}`);
  }) as typeof fetch), media), tools = linkedinTools(provider), name = 'linkedin_send_conversion_events';
  const operation = (payload: Row): WriteOperation => { const { account_id: _account, ...parsed } = tools.find(item => item.name === name)!.input.parse({ account_id: ACCOUNT, conversion_id: RULE, ...payload }) as Row; return { tool: name, provider: 'linkedin', accountId: ACCOUNT, kind: 'create', payload: parsed }; };
  return { provider, tools, operation, introspections, preview: (payload: Row) => provider.previewWrite(operation(payload), guard), apply: (payload: Row) => provider.applyWrite(operation(payload), guard), writes: () => calls.filter(item => item.method !== 'GET') };
}
const shown = (preview: WritePreview) => Object.fromEntries(preview.review!.fields.map(field => [field.label, field.after]));
const refused = (batchIndex: number) => Response.json({ status: 400, serviceErrorCode: 100, message: `Validation failed because [{field=Invalid Conversion time, batchIndex=${batchIndex}, type=INVALID_CONVERSION_TIME_FIELD_VALUE, message=Conversion time should be within 90 days.}]` }, { status: 400 });

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('LinkedIn conversion events', () => {
  it('says when phone numbers in a file may have no country code', async () => {
    const own = setup({ csv: 'phone,date\n491701234567,2026-12-22T10:00:00Z\n' });
    expect((await own.preview({ ...file })).review!.notices).toContainEqual(expect.stringContaining('1 phone number has no + or 00 in front.'));
  });

  it('sends leads from a file, hashed and with an ID that stays the same', async () => {
    const csv = 'Bestellnummer;Datum;E-Mail;Vorname;Nachname;Firma;Position;Land;Betrag;Notiz\n1;22.12.2026;Mary@Example.com;Mary;Smith;Example  GmbH;CEO;de;"1.250,00";x\n2;1.12.2026;tom@example.com;Tom;;Example GmbH;;de;;x\n3;1.9.2026;old@example.com;;;;;;;x\n4;22.12.2026;;Ann;;;;;;x\n';
    const own = setup({ csv }), payload = { ...file, time_zone: 'Europe/Berlin', defaults: { currency: 'eur' } }, preview = await own.preview(payload);
    expect(preview).toMatchObject({ serverValidated: false, summary: 'Send 2 conversion events to LinkedIn conversion "Qualified leads"', notes: ['LinkedIn cannot check events in advance. It decides when you approve.'] });
    expect(shown(preview)).toEqual({
      Events: '2 Qualified lead', 'Total value': '1,250.00 EUR', Happened: '1 Dec 2026, 12:00 to 22 Dec 2026, 12:00 (Europe/Berlin)', 'Matched by': 'Email, first name, last name, company, job title, country', 'Columns not used': 'Notiz',
      'Left out': '1 older than 90 days, which LinkedIn does not take, 1 without an email, phone, full name, click ID or other data to match a person',
    });
    expect(preview.review!.notices).toEqual([
      'LinkedIn uses these events for reports and to optimize your ads. They cannot be taken back.', 'Adport hashes the data before it goes to LinkedIn, except: company, job title, country. You need the right to use it for ads.',
      'Send each event only once. LinkedIn may count it again if you send it twice.',
      'Events without an event ID may count twice if the Insight Tag on your website reports them too.', 'It can take up to 72 hours until the events show in reports.',
    ]);
    expect(own.writes()).toEqual([]);
    await expect(own.apply(payload)).resolves.toEqual({ applied: true, resourceIds: [RULE], details: { conversion_id: RULE, events_sent: 2, events_received: 2 }, warnings: [] });
    expect(own.writes().map(({ path, body }) => ({ path, body }))).toEqual([{ path: 'conversionEvents', body: { elements: [
      { conversion: `urn:lla:llaPartnerConversion:${RULE}`, conversionHappenedAt: Date.UTC(2026, 11, 22, 11), eventId: expect.stringMatching(/^adport-[a-f0-9]{32}$/), conversionValue: { currencyCode: 'EUR', amount: '1250' },
        user: { userIds: [{ idType: 'SHA256_EMAIL', idValue: sha('mary@example.com') }], userInfo: { hashedFirstName: sha('mary'), hashedLastName: sha('smith'), companyName: 'Example GmbH', title: 'CEO', countryCode: 'DE' } } },
      { conversion: `urn:lla:llaPartnerConversion:${RULE}`, conversionHappenedAt: Date.UTC(2026, 11, 1, 11), eventId: expect.any(String), user: { userIds: [{ idType: 'SHA256_EMAIL', idValue: sha('tom@example.com') }] } },
    ] } }]);
    expect(Object.fromEntries(own.writes()[0]!.headers)).toMatchObject({ 'x-restli-method': 'BATCH_CREATE', 'linkedin-version': '202611', 'x-restli-protocol-version': '2.0.0' });
    expect(JSON.stringify([preview, own.writes()])).not.toMatch(/mary@|smith|tom@/i);
    await own.apply(payload);
    expect(own.writes()[1]!.body).toEqual(own.writes()[0]!.body);
    expect((await own.provider.previewWrite(own.operation(payload), { ...guard, applying: true })).changes).toEqual(preview.changes);
  });

  it('binds the approval to the rows that could be sent at the time of the preview', async () => {
    const own = setup({ csv: 'email,date\na@example.com,2026-12-23T10:00:00Z\nb@example.com,2026-12-24T10:10:00Z\n' }), payload = { ...file }, { fingerprint } = await own.preview(payload);
    vi.setSystemTime(new Date('2026-12-24T10:05:00Z'));
    expect((await own.preview(payload)).fingerprint).toBe(fingerprint);
    vi.setSystemTime(new Date('2026-12-24T10:12:00Z'));
    expect((await own.preview(payload)).fingerprint).not.toBe(fingerprint);
  });

  it('sends a few events with every way to recognize a person', async () => {
    const own = setup(), lead = '123e4adfv9-8d5c-49ca-931b-fdgfgr123-4';
    await own.apply({ events: [
      { ...call, event_id: 'order-1', customer: { ...call.customer, external_id: 'user_123', ip_address: '203.0.113.7', li_fat_id: 'ufh8h5-gh6t7-ph4j7h-mkl86n1', android_ad_id: 'CDDA802E-12CD-4B9C-87AD-0794D394C912' } },
      { event_time: '2026-12-10T10:00:00Z', customer: { lead_id: lead } },
    ] });
    expect(own.writes()[0]!.body.elements.map((item: Row) => [item.eventId, item.user])).toEqual([
      ['order-1', { userIds: [{ idType: 'SHA256_PHONE', idValue: PHONE }, { idType: 'LINKEDIN_FIRST_PARTY_ADS_TRACKING_UUID', idValue: 'ufh8h5-gh6t7-ph4j7h-mkl86n1' }, { idType: 'SHA256_IP_ADDRESS', idValue: sha('203.0.113.7') }, { idType: 'GOOGLE_AID', idValue: 'cdda802e-12cd-4b9c-87ad-0794d394c912' }], externalIds: [sha('user_123')] }],
      [expect.any(String), { userIds: [], lead: `urn:li:leadGenFormResponse:${lead}` }],
    ]);
    expect(own.tools.find(item => item.name === 'linkedin_send_conversion_events')!.sensitiveInputs).toEqual(['events']);
    expect(JSON.stringify(own.operation({ events: [call] }).payload)).not.toMatch(/555|1212/);
  });

  it('picks one kind of event from a file with several', async () => {
    const csv = 'email,date,event\na@example.com,2026-12-22,qualified lead\nb@example.com,2026-12-22,Won\n', own = setup({ csv });
    await expect(own.preview(file)).rejects.toThrow('The file has several kinds of events (Qualified lead, Won), and "Qualified leads" counts one kind: Qualified lead. Pass event_name');
    expect(shown(await own.preview({ ...file, event_name: 'won' }))).toMatchObject({ Events: '1 Won', 'Counted as': 'Qualified lead', 'Left out': '1 with another event name than won' });
  });

  it('leaves out rows with a currency that does not exist', async () => {
    const own = setup({ csv: 'email,date,value,currency\na@example.com,2026-12-22,5,EUR\nb@example.com,2026-12-22,5,EUX\n' });
    expect(shown(await own.preview(file))).toMatchObject({ Events: '1 Qualified lead', 'Total value': '5.00 EUR', 'Left out': '1 in a currency that does not exist (EUX)' });
  });

  it.each([
    ['a website conversion', { conversionMethod: 'INSIGHT_TAG' }, 'counts visits to your website through the Insight Tag'], ['a conversion that is off', { enabled: false }, 'is switched off'],
  ])('refuses %s', async (_name, change, message) => { await expect(setup({ rule: change }).preview({ events: [call] })).rejects.toThrow(message); });

  it.each([
    [{ event_time: '2026-09-20T10:00:00Z' }, 'Event 1 is older than 90 days'], [{ event_time: '2026-12-25T10:00:00Z' }, 'Event 1 is in the future'], [{ currency: undefined }, 'with a value but no currency'], [{ currency: 'EUX' }, 'in a currency that does not exist (EUX)'], [{ customer: { first_name: 'Mary', company: 'Example' } }, 'without an email, phone, full name'],
  ])('checks events before the approval %#', async (change, message) => { await expect(setup().preview({ events: [{ ...call, ...change }] })).rejects.toThrow(message); });

  it('says what keeps events from counting', async () => {
    const notices = async (change: Row, item: Row = call) => (await setup({ rule: change }).preview({ events: [item] })).review!.notices.join(' ');
    expect(await notices({ campaigns: [], associatedCampaigns: [] })).toContain('No campaign uses this conversion yet');
    expect(await notices({ valueType: 'NO_VALUE' })).toContain('This conversion has no value.');
    expect(await notices({ valueType: 'FIXED', value: { amount: '20', currencyCode: 'EUR' } })).toContain('always counts 20 EUR');
    expect(await notices({ type: 'PURCHASE' }, { ...call, value: undefined, currency: undefined })).toContain('1 purchase has no value');
  });

  it('says before the approval that a permission is missing, when LinkedIn tells', async () => {
    const own = setup({ scopes: { active: true, scope: 'rw_ads,r_ads_reporting' } });
    await expect(own.preview({ events: [call] })).rejects.toMatchObject({ code: 'NOT_CONNECTED', message: expect.stringContaining('no permission for sending conversions (rw_conversions)'), details: { missing_permission: 'rw_conversions' } });
    expect(own.introspections).toEqual(['client_id=app&client_secret=secret&token=token']);
    for (const scopes of [{ active: true, scope: 'rw_ads,rw_conversions' }, { active: false }, new Response('no', { status: 500 })]) await expect(setup({ scopes }).preview({ events: [call] })).resolves.toBeDefined();
    await expect(setup({ answers: [Response.json({ status: 403, message: 'Not enough permissions' }, { status: 403 })] }).apply({ events: [call] })).rejects.toThrow(/LinkedIn received 0 of 1 events[^]*no permission for sending conversions[^]*Correct the problem and send the events again\./);
  });

  it('sends 5,000 events at a time and names the event that LinkedIn refuses', async () => {
    const csv = `email,date,order id\n${Array.from({ length: 5002 }, (_, index) => `p${index}@example.com,2026-12-22,A${index}`).join('\n')}`, own = setup({ csv });
    await own.apply(file);
    expect(own.writes().map(item => item.body.elements.length)).toEqual([5000, 2]);
    const failing = setup({ csv, answers: [new Response(null, { status: 201 }), refused(1)] });
    await expect(failing.apply(file)).rejects.toThrow(/received 5,000 of 5,002 events, then stopped:[^]*because of the one of 22 Dec 2026, 12:00, order A5001 \(INVALID_CONVERSION_TIME_FIELD_VALUE\)[^]*has the first 5,000 events of your list, up to the one of 22 Dec 2026, 12:00, order A4999\. Correct the problem and send only the rest\. LinkedIn may count an event again/);
  });

  it('does not suggest sending again when the result is unknown', async () => {
    for (const answer of [new TypeError('fetch failed'), Response.json({ status: 502 }, { status: 502 }), new Response('<html>', { status: 201 })]) await expect(setup({ answers: [answer] }).apply({ events: [call] })).rejects.toThrow('It is not known whether it took them. Check the conversion in LinkedIn Campaign Manager before you send the events again.');
  });

  it('reports events that LinkedIn left out', async () => {
    await expect(setup({ answers: [Response.json({ elements: [{ status: 201 }, { status: 400 }] })] }).apply({ events: [call, { ...call, event_time: '2026-12-21T10:00:00Z' }] })).resolves.toMatchObject({ details: { events_sent: 2, events_received: 1 }, warnings: ['LinkedIn took 1 of 2 events.'] });
  });
});
