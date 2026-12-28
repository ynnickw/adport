import { describe, expect, it } from 'vitest';
import { file, MARY, sha, shown, uploads } from '../../core/test/fixtures/customer-lists.js';
import { PinterestAdsClient, PINTEREST_TOKEN_URL } from '../src/client.js';
import { PinterestAdsProvider } from '../src/provider.js';

// Requests follow Pinterest's v5 OpenAPI 5.28.0, as in audiences.test.ts. What a list may hold follows Pinterest's help page about audiences,
// read on 2026-12-23. Answers are simulated.
type Row = Record<string, any>;
const ACCOUNT = '549000000001', AUDIENCE = '549000000005', LIST = '549000000006';

async function setup({ csv = '', audience = {}, refuse }: { csv?: string; audience?: Row; refuse?: string } = {}) {
  const writes: Array<{ method: string; path: string; body: Row }> = [], list = { id: LIST, ad_account_id: ACCOUNT, name: 'Customers', status: 'READY', is_nca: false, num_batches: 1, num_uploaded_user_records: 1, num_removed_user_records: 0 };
  const row = { id: AUDIENCE, ad_account_id: ACCOUNT, name: 'Customers', audience_type: 'CUSTOMER_LIST', rule: { customer_list_id: LIST }, status: 'READY', size: 4200, is_nca: false, ...audience };
  const client = new PinterestAdsClient({ clientId: 'client', clientSecret: 'secret', refreshToken: 'refresh' }, async (raw, init = {}) => {
    if (String(raw) === PINTEREST_TOKEN_URL) return Response.json({ access_token: 'access', expires_in: 3600 });
    const path = new URL(String(raw)).pathname.replace(`/v5/ad_accounts/${ACCOUNT}/`, '');
    if (init.method === 'GET' && path === `audiences/${AUDIENCE}`) return Response.json(row);
    if (init.method === 'GET' && path === `customer_lists/${LIST}`) return Response.json(list);
    if (init.method === 'GET') throw new Error(`Unexpected call ${path}`);
    const body = JSON.parse(String(init.body)); writes.push({ method: init.method!, path, body });
    if (path === refuse) return Response.json({ code: 400, message: 'Invalid' }, { status: 400 });
    return Response.json(path === 'audiences' ? { ...row, ...body } : { ...list, ...(body.name ? { name: body.name } : {}) });
  });
  return { ...await uploads(new PinterestAdsProvider(client), ACCOUNT, csv), writes };
}

describe('Pinterest customer lists', () => {
  it('creates the customer list, then the audience, then adds the rest', async () => {
    const emails = Array.from({ length: 10_001 }, (_, index) => `p${index}@example.com`), own = await setup({ csv: `email,phone\n${emails.map(email => `${email},+491701234567`).join('\n')}` }), result = await own.apply({ new_audience: { name: 'Buyers' }, ...file });
    expect(shown(result)).toEqual({ 'New audience': 'Buyers', 'People to add': '10,001 people', 'Matched by': 'Email', 'Columns not used': 'phone' });
    expect(result.result).toMatchObject({ resourceIds: [AUDIENCE], details: { audience_id: AUDIENCE, people_sent: 10_001 } });
    expect(own.writes).toEqual([
      { method: 'POST', path: 'customer_lists', body: { name: 'Buyers', list_type: 'EMAIL', is_nca: false, records: emails.slice(0, 10_000).map(sha).join(',') } },
      { method: 'POST', path: 'audiences', body: { ad_account_id: ACCOUNT, name: 'Buyers', audience_type: 'CUSTOMER_LIST', rule: { customer_list_id: LIST } } },
      { method: 'PATCH', path: `customer_lists/${LIST}`, body: { operation_type: 'ADD', records: sha(emails[10_000]!) } },
    ]);
  });

  it('changes the list behind an audience', async () => {
    const own = await setup(), result = await own.apply({ audience_id: AUDIENCE, action: 'remove', people: [{ email: 'mary@example.com' }] });
    expect(shown(result)).toMatchObject({ 'People to remove': '1 person', 'In the audience now': 'About 4,200' });
    expect(own.writes).toEqual([{ method: 'PATCH', path: `customer_lists/${LIST}`, body: { operation_type: 'REMOVE', records: MARY } }]);
  });

  it('uses either emails or advertising IDs, whichever more people have', async () => {
    const own = await setup({ csv: 'email,maid\nmary@example.com,AB1234CD-E123-12FA-A123-123456789012\n,ab1234cd-e123-12fa-a123-123456789013' }); await own.apply({ new_audience: { name: 'Buyers' }, ...file });
    expect(own.writes[0]!.body).toMatchObject({ list_type: 'MAID', records: [sha('ab1234cd-e123-12fa-a123-123456789012'), sha('ab1234cd-e123-12fa-a123-123456789013')].join(',') });
  });

  it('names the customer list when the audience could not be created', async () => {
    const own = await setup({ refuse: 'audiences' }), error = await own.apply({ new_audience: { name: 'Buyers' }, people: [{ email: 'mary@example.com' }] }).catch((caught: Error) => caught) as Error;
    expect(error.message).toContain(`The people are in customer list ${LIST}, but Pinterest did not create the audience.`); expect(JSON.stringify(error)).not.toContain(MARY);
  });

  it.each([[{ audience_type: 'VISITOR', rule: { visitor_source_id: ['9'] } }, 'add', 'only be added to a customer list'], [{}, 'replace', 'Pinterest cannot replace a list in one step']])('refuses %o with %s', async (audience, action, message) => {
    const own = await setup({ audience }); await expect(own.preview({ audience_id: AUDIENCE, action, people: [{ email: 'mary@example.com' }] })).rejects.toThrow(message); expect(own.writes).toEqual([]);
  });
});
