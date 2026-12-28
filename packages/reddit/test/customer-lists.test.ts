import { describe, expect, it } from 'vitest';
import { file, MARY, sha, shown, uploads } from '../../core/test/fixtures/customer-lists.js';
import { RedditAdsClient, REDDIT_TOKEN_URL } from '../src/client.js';
import { RedditAdsProvider } from '../src/provider.js';

// Requests follow Reddit's v3 OpenAPI, as in management.test.ts. Spelling follows "About match keys", read on 2026-12-23, and for emails the
// guides of Reddit's partners Tealium and Fivetran, read on the same day. Answers are simulated.
type Row = Record<string, any>;
const ACCOUNT = 'a2_test';

async function setup({ csv = '', audience = {}, answer }: { csv?: string; audience?: Row; answer?: (path: string, count: number) => Response | undefined } = {}) {
  const writes: Array<{ method: string; path: string; body: Row }> = [], row = { id: 'audience-1', ad_account_id: ACCOUNT, name: 'Customers', type: 'CUSTOMER_LIST', status: 'VALID', ...audience };
  const client = new RedditAdsClient({ clientId: 'client', clientSecret: 'secret', refreshToken: 'refresh', userAgent: 'desktop:adport.test:v0.7 (by /u/adporttest)' }, async (raw, init = {}) => {
    if (String(raw) === REDDIT_TOKEN_URL) return Response.json({ access_token: 'access', expires_in: 3600 });
    const path = new URL(String(raw)).pathname.replace('/api/v3/', '');
    if (init.method === 'GET' && path === 'custom_audiences/audience-1') return Response.json({ data: row });
    if (init.method === 'GET' && path === `ad_accounts/${ACCOUNT}/custom_audiences`) return Response.json({ data: [row], pagination: {} });
    writes.push({ method: init.method!, path, body: JSON.parse(String(init.body)).data });
    return answer?.(path, writes.length) ?? Response.json({ data: path.endsWith('/users') ? {} : { ...row, id: 'audience-2', name: writes[0]!.body.name } });
  });
  return { ...await uploads(new RedditAdsProvider(client), ACCOUNT, csv), writes };
}
const ID = 'AB1234CD-E123-12FA-A123-123456789012';

describe('Reddit customer lists', () => {
  it('creates a list and sends one kind of data per request', async () => {
    const own = await setup({ csv: `email,idfa,phone\nMary.Miller+news@example.com,${ID},+491701234567\n,${ID.toLowerCase()},` }), result = await own.apply({ new_audience: { name: 'Buyers' }, ...file });
    expect(shown(result)).toEqual({ 'New audience': 'Buyers', 'People to add': '2 people', 'Matched by': 'Email, advertising ID', 'Columns not used': 'phone' });
    expect(result.result).toMatchObject({ resourceIds: ['audience-2'], details: { people_sent: 2 } });
    expect(own.writes).toEqual([
      { method: 'POST', path: `ad_accounts/${ACCOUNT}/custom_audiences`, body: { name: 'Buyers', type: 'CUSTOMER_LIST' } },
      { method: 'PATCH', path: 'custom_audiences/audience-2/users', body: { action_type: 'ADD', column_order: ['EMAIL_SHA256'], user_data: [[sha('marymiller@example.com')]] } },
      { method: 'PATCH', path: 'custom_audiences/audience-2/users', body: { action_type: 'ADD', column_order: ['MAID_SHA256'], user_data: [[sha(ID)], [sha(ID.toLowerCase())]] } },
    ]);
  });

  it('removes people in batches and says where it stopped', async () => {
    const csv = `email\n${Array.from({ length: 2501 }, (_, index) => `p${index}@example.com`).join('\n')}`, own = await setup({ csv });
    await own.apply({ audience_id: 'audience-1', action: 'remove', ...file });
    expect(own.writes.map(({ body }) => [body.action_type, body.user_data.length])).toEqual([['REMOVE', 2500], ['REMOVE', 1]]);
    const stopped = await setup({ csv, answer: (_path, count) => count === 2 ? Response.json({ error: { code: 400, message: 'Bad request' } }, { status: 400 }) : undefined });
    await expect(stopped.apply({ audience_id: 'audience-1', ...file })).rejects.toThrow('Reddit took 2,500 of 2,501 entries, then stopped');
  });

  it.each([
    [{ type: 'PIXEL' }, 'add', 'only be added to a customer list'], [{ customer_list_config: { provider: 'LIVERAMP' } }, 'add', 'Another service fills this customer list'], [{ ad_account_id: 'a2_other' }, 'add', 'audience ownership mismatch'], [{}, 'replace', 'Reddit cannot replace a list in one step'],
  ])('refuses %o with %s', async (audience, action, message) => { const own = await setup({ audience }); await expect(own.preview({ audience_id: 'audience-1', action, people: [{ email: 'mary@example.com' }] })).rejects.toThrow(message); expect(own.writes).toEqual([]); });

  it('keeps emails that are already hashed', async () => { const own = await setup(); await own.apply({ audience_id: 'audience-1', people: [{ email: MARY }] }); expect(own.writes[0]!.body.user_data).toEqual([[MARY]]); });
});
