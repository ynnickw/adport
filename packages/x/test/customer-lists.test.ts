import { describe, expect, it } from 'vitest';
import { file, MARY, sha, shown, uploads } from '../../core/test/fixtures/customer-lists.js';
import { XAdsClient } from '../src/client.js';
import { XAdsProvider } from '../src/provider.js';

// Requests, limits and spelling follow X's pages about audiences and web conversions, read on 2026-12-23. Answers are simulated.
type Row = Record<string, any>;
const ACCOUNT = '18ce0000qa1';

async function setup({ csv = '', audience = {}, failAt }: { csv?: string; audience?: Row; failAt?: number } = {}) {
  const writes: Array<{ path: string; query: Row; body?: Row[] }> = [], base = `/12/accounts/${ACCOUNT}`, row = { id: '2906h', name: 'Newsletter', description: null, audience_type: 'CRM', permission_level: 'READ_WRITE', owner_account_id: ACCOUNT, deleted: false, targetable: true, targetable_types: ['CRM', 'EXCLUDED_CRM'], reasons_not_targetable: [], partner_source: 'OTHER', audience_size: 4200, ...audience };
  const client = new XAdsClient({ consumerKey: 'inert-key', consumerSecret: 'inert-secret', accessToken: 'inert-token', accessTokenSecret: 'inert-token-secret' }, async (raw, init = {}) => {
    const url = new URL(String(raw)), path = url.pathname.replace(base, ''), reply = (data: unknown) => Response.json({ data, request: { params: { account_id: ACCOUNT } } });
    if (init.method === 'GET' && path === '') return reply({ id: ACCOUNT, name: 'QA', timezone: 'UTC', approval_status: 'ACCEPTED', deleted: false });
    if (init.method === 'GET' && path === '/custom_audiences/2906h') return reply(row);
    if (init.method === 'GET') throw new Error(`Unexpected call ${path}`);
    const body = init.body ? JSON.parse(String(init.body)) as Row[] : undefined; writes.push({ path, query: Object.fromEntries(url.searchParams), ...(body ? { body } : {}) });
    if (writes.length === failAt) return Response.json({ errors: [{ code: 'INVALID_PARAMETER', message: 'Invalid' }] }, { status: 400 });
    const count = body?.[0]!.params.users.length;
    return reply(path === '/custom_audiences' ? { ...row, id: '3a01', name: url.searchParams.get('name') } : { success_count: count, total_count: count });
  });
  return { ...await uploads(new XAdsProvider(client), ACCOUNT, csv), writes };
}

describe('X customer lists', () => {
  it('creates a list and keeps everything about a person together', async () => {
    const own = await setup({ csv: 'email,phone,twitter,idfa\nMary@example.com,+49 170 1234567,@Mary_1,AB1234CD-E123-12FA-A123-123456789012\ntom@example.com,,,' }), result = await own.apply({ new_audience: { name: 'Buyers' }, ...file });
    expect(shown(result)).toEqual({ 'New audience': 'Buyers', 'People to add': '2 people', 'Matched by': 'Email, phone, advertising ID, X username' });
    expect(result.result).toMatchObject({ resourceIds: ['3a01'], details: { people_sent: 2, entries_received: 2 } });
    expect(own.writes).toEqual([
      { path: '/custom_audiences', query: { name: 'Buyers' } },
      { path: '/custom_audiences/3a01/users', query: {}, body: [{ operation_type: 'Update', params: { users: [{ email: [MARY], phone_number: [sha('+491701234567')], device_id: [sha('ab1234cd-e123-12fa-a123-123456789012')], handle: [sha('mary_1')] }, { email: [sha('tom@example.com')] }] } }] },
    ]);
  });

  it('removes people in batches and says where it stopped', async () => {
    const csv = `email\n${Array.from({ length: 2501 }, (_, index) => `p${index}@example.com`).join('\n')}`, own = await setup({ csv }), result = await own.apply({ audience_id: '2906h', action: 'remove', ...file });
    expect(shown(result)).toMatchObject({ 'People to remove': '2,501 people', 'In the audience now': 'About 4,200' });
    expect(own.writes.map(({ body }) => [body![0]!.operation_type, body![0]!.params.users.length])).toEqual([['Delete', 2500], ['Delete', 1]]);
    await expect((await setup({ csv, failAt: 2 })).apply({ audience_id: '2906h', ...file })).rejects.toThrow('X took 2,500 of 2,501 entries, then stopped');
  });

  it.each([[{ audience_type: 'WEB' }, 'add', 'only be added to a customer list'], [{ owner_account_id: 'other' }, 'add', 'owned and writable by the selected account'], [{ permission_level: 'READ_ONLY' }, 'add', 'owned and writable by the selected account'], [{}, 'replace', 'X cannot replace a list in one step']])('refuses %o with %s', async (audience, action, message) => {
    const own = await setup({ audience }); await expect(own.preview({ audience_id: '2906h', action, people: [{ email: 'mary@example.com' }] })).rejects.toThrow(message); expect(own.writes).toEqual([]);
  });
});
