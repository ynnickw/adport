import { describe, expect, it } from 'vitest';
import { file, MARY, sha, shown, uploads } from '../../core/test/fixtures/customer-lists.js';
import { MetaGraphClient } from '../src/client.js';
import { MetaAdsProvider } from '../src/provider.js';

// Requests and answers follow Meta's customer file guide and Business SDK v27.0.2, read on 2026-12-23.
// Customer lists have no dry run, so every answer to a write below is simulated.
type Row = Record<string, any>;
const ACCOUNT = '1234';

async function setup(options: { csv?: string; audience?: Row; answers?: Array<Row | Response> } = {}) {
  const calls: Array<{ method: string; path: string; body: Row }> = [], answers = [...options.answers ?? []];
  const provider = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'test' }, 'v26.0', (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), path = url.pathname.replace('/v26.0/', ''), body = Object.fromEntries([...new URLSearchParams(String(init.body ?? '')), ...(init.method === 'DELETE' ? url.searchParams : [])].map(([key, value]) => { try { return [key, JSON.parse(value)]; } catch { return [key, value]; } }));
    calls.push({ method: init.method!, path, body });
    if (init.method !== 'GET') { const next = answers.shift(); return next instanceof Response ? next : Response.json(next ?? (path.endsWith('customaudiences') ? { id: '901' } : { audience_id: '900', session_id: '1', num_received: body.payload.data.length, num_invalid_entries: 0 })); }
    if (path === '900') return Response.json({ id: '900', account_id: ACCOUNT, name: 'Newsletter', subtype: 'CUSTOM', operation_status: { code: 200 }, permission_for_actions: { can_edit: true }, approximate_count_lower_bound: 4000, approximate_count_upper_bound: 4700, ...options.audience });
    throw new Error(`Unexpected call ${init.method} ${path}`);
  }) as typeof fetch));
  return { ...await uploads(provider, ACCOUNT, options.csv ?? ''), writes: () => calls.filter(call => call.method !== 'GET') };
}
const people = [{ email: 'mary@example.com' }], created = { new_audience: { name: 'Customers', customer_file_source: 'USER_PROVIDED_ONLY' } }, long = (length: number) => `email\n${Array.from({ length }, (_, index) => `p${index}@example.com`).join('\n')}`;

describe('Meta customer lists', () => {
  it('sends hashes, and advertising IDs as they are', async () => {
    const own = await setup({ csv: 'email;phone;fn;external_id;madid\nmary@example.com;+49 170 1234567;Mary;c-1;AB1234CD-E123-12FA-A123-123456789012' }), result = await own.apply({ audience_id: '900', ...file });
    expect(result).toMatchObject({ applied: true, result: { resourceIds: ['900'], details: { audience_id: '900', people_sent: 1, entries_received: 1 } } });
    expect(result.preview.review.notices[0]).toContain('Adport hashes everything except the advertising ID before it goes to Meta.');
    expect(own.writes()).toEqual([{ method: 'POST', path: '900/users', body: { payload: { schema: ['EMAIL', 'PHONE', 'FN', 'EXTERN_ID', 'MADID'], data: [[MARY, sha('491701234567'), sha('mary'), sha('c-1'), 'ab1234cd-e123-12fa-a123-123456789012']] }, session: { session_id: expect.any(Number), batch_seq: 1, last_batch_flag: true, estimated_num_total: 1 } } }]);
  });

  it('creates a list and splits it into batches of one session', async () => {
    const own = await setup({ csv: long(20_001), answers: [{ id: '901' }, { num_received: 10_000, num_invalid_entries: 0 }, { num_received: 20_000, num_invalid_entries: 3 }, { num_received: 20_001, num_invalid_entries: 3 }] });
    const result = await own.apply({ ...created, ...file, limited_data_use: true });
    expect(shown(result)).toEqual({ 'New audience': 'Customers', 'People to add': '20,001 people', 'Matched by': 'Email', 'Limited Data Use': 'On' });
    expect(result.result).toMatchObject({ resourceIds: ['901'], details: { people_sent: 20_001, entries_received: 20_001, entries_not_read: 3 }, warnings: ['Meta could not read 3 of the entries.'] });
    const [audience, ...batches] = own.writes(), sessions = batches.map(call => call.body.session), payloads = batches.map(call => call.body.payload);
    expect(audience).toMatchObject({ path: 'act_1234/customaudiences', body: { name: 'Customers', customer_file_source: 'USER_PROVIDED_ONLY', subtype: 'CUSTOM' } });
    expect(sessions.map(({ batch_seq, last_batch_flag }) => [batch_seq, last_batch_flag])).toEqual([[1, false], [2, false], [3, true]]);
    expect(new Set(sessions.map(item => item.session_id)).size).toBe(1);
    expect(payloads.map(item => item.data.length)).toEqual([10_000, 10_000, 1]);
    expect(payloads[2]).toEqual({ schema: ['EMAIL', 'DATA_PROCESSING_OPTIONS'], data: [[sha('p20000@example.com'), ['LDU']]] });
  });

  it('removes and replaces people', async () => {
    const remove = await setup();
    expect(shown(await remove.apply({ audience_id: '900', action: 'remove', people }))).toMatchObject({ 'People to remove': '1 person', 'In the audience now': 'About 4,000 to 4,700' });
    expect(remove.writes()).toEqual([{ method: 'DELETE', path: '900/users', body: { payload: { schema: ['EMAIL'], data: [[MARY]] } } }]);
    const replace = await setup(); await replace.apply({ audience_id: '900', action: 'replace', people });
    expect(replace.writes()).toMatchObject([{ method: 'POST', path: '900/usersreplace', body: { session: { batch_seq: 1, last_batch_flag: true } } }]);
  });

  // Seen live on 2026-12-23: a list of 30 people, right after it was created.
  it('adds and removes people while Meta updates, and does not overstate a small list', async () => {
    const audience = { operation_status: { code: 300, description: 'Updating' }, approximate_count_lower_bound: 1000, approximate_count_upper_bound: 1000 };
    await expect((await setup({ audience })).apply({ audience_id: '900', people })).resolves.toMatchObject({ applied: true });
    expect(shown(await (await setup({ audience })).apply({ audience_id: '900', action: 'remove', people }))).toMatchObject({ 'In the audience now': '1,000 or fewer' });
  });

  it('says how far it came when Meta stops', async () => {
    const failure = () => Response.json({ error: { message: 'Terms not accepted', code: 2650, type: 'OAuthException' } }, { status: 400 });
    await expect((await setup({ csv: long(10_001), answers: [{ num_received: 10_000 }, failure()] })).apply({ audience_id: '900', ...file })).rejects.toThrow(/Meta took 10,000 of 10,001 entries, then stopped:.*Terms not accepted[^]*Nobody is counted twice\./);
    await expect((await setup({ answers: [{ id: '901' }, failure()] })).apply({ ...created, people })).rejects.toThrow(/none of the people[^]*with audience_id 901/);
  });

  it.each([
    ['another kind of audience', { subtype: 'LOOKALIKE' }, 'add', 'only be added to a customer list'], ['a shared audience', { permission_for_actions: { can_edit: false } }, 'add', 'does not let this ad account edit'],
    ['a restricted audience', { operation_status: { code: 471 } }, 'add', 'Meta restricted this audience'], ['a replace while Meta updates', { operation_status: { code: 300 } }, 'replace', 'still updating'],
    ['another replace while one runs', { operation_status: { code: 414 } }, 'replace', 'still replacing'], ['adding people while a replace runs', { operation_status: { code: 414 } }, 'add', 'still replacing'], ['customer values', { is_value_based: true }, 'replace', 'customer values'],
  ])('refuses %s', async (_name, audience, action, message) => { await expect((await setup({ audience })).preview({ audience_id: '900', action, people })).rejects.toThrow(message); });

  it('asks who collected the data', async () => { await expect((await setup()).preview({ new_audience: { name: 'Customers' }, people })).rejects.toThrow('Meta asks who collected the data'); });
});
