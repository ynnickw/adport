import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SnapchatAdsClient, SNAPCHAT_TOKEN_URL } from '../src/client.js';
import { SnapchatAdsProvider } from '../src/provider.js';
import { snapchatTools } from '../src/tools.js';

// Log shapes: examples of https://developers.snap.com/api/marketing-api/Ads-API/audit-logs, read on 2026-12-26.
type Row = Record<string, unknown>;
const log = (id: string, entity: string, type: string, values?: Row, more: Row = {}): Row => ({ id, updated_at: '2026-12-25T14:48:00.194Z', created_at: '2026-12-25T14:48:00.194Z', name: `Badger ${entity}`, action: 'UPDATED', user_id: 'user-1', email: 'honey.badger@example.com', event_at: '2026-12-25T14:48:00.991Z', app_id: 'app-1', app_name: 'Honey badger App', entity_id: entity, entity_type: type, ...(values ? { update_value_records: values } : {}), ...more });
const paused = log('l1', 'c1', 'CAMPAIGN', { status: { before_value: '"ACTIVE"', after_value: '"PAUSED"' } });
const SINGULAR: Record<string, string> = { adaccounts: 'adaccount', campaigns: 'campaign', adsquads: 'adsquad', ads: 'ad', creatives: 'creative', changelogs: 'changelog' };

function setup(logs: Record<string, Row[]>, extra: Record<string, Row[]> = {}) {
  const calls: string[] = [], recent = { updated_at: '2026-12-25T14:48:00.991Z' }, old = { updated_at: '2026-11-01T00:00:00.000Z' };
  const campaign = { id: 'c1', ad_account_id: 'a1', ...recent }, squad = { id: 's1', campaign_id: 'c1', ...recent }, ad = { id: 'd1', ad_squad_id: 's1', ...recent };
  const rows: Record<string, Row[]> = {
    'adaccounts/a1': [{ id: 'a1', name: 'Example', currency: 'EUR', timezone: 'Europe/Berlin', status: 'ACTIVE' }],
    'adaccounts/a1/campaigns': [campaign, { id: 'c2', ad_account_id: 'a1', ...old }], 'adaccounts/a1/adsquads': [squad], 'adaccounts/a1/ads': [ad], 'adaccounts/a1/creatives': [{ id: 'r1', ad_account_id: 'a1', ...old }],
    'campaigns/c1': [campaign], 'campaigns/c9': [{ id: 'c9', ad_account_id: 'other' }], 'campaigns/c1/adsquads': [squad], 'campaigns/c1/ads': [ad], 'adsquads/s1': [squad], 'ads/d1': [ad], ...extra,
  };
  const provider = new SnapchatAdsProvider(new SnapchatAdsClient({ clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh' }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    if (String(raw) === SNAPCHAT_TOKEN_URL) return Response.json({ access_token: 'token', expires_in: 1800 });
    const url = new URL(String(raw)), path = url.pathname.replace('/v1/', ''), changelog = /^(?:\w+)\/(\w+)\/external_changelogs$/.exec(path)?.[1];
    expect(init.method).toBe('GET');
    calls.push(path);
    if (changelog) expect(url.search).toBe('?limit=50');
    const found = changelog ? logs[changelog] ?? [] : rows[path], plural = changelog ? 'changelogs' : path.split('/').filter(part => part in SINGULAR).at(-1)!;
    if (!found) throw new Error(`Unexpected call ${path}`);
    return Response.json({ request_status: 'SUCCESS', paging: {}, [plural]: found.map(item => ({ sub_request_status: 'SUCCESS', [SINGULAR[plural]!]: item })) });
  }) as typeof fetch)), tool = snapchatTools(provider).find(item => item.name === 'snapchat_change_history')!;
  const run = async (input: Row = {}) => { const result = await tool.handler(tool.input.parse({ account_id: 'a1', ...input }) as never, {} as never); expect(tool.output!.safeParse(result).success).toBe(true); return result as { changes: Row[]; next_cursor?: string } & Row; };
  return { calls, run, tool, logged: () => calls.filter(path => path.endsWith('external_changelogs')) };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

it('collects the logs of everything that changed, newest first', async () => {
  const own = setup({
    c1: [paused, log('l0', 'c1', 'CAMPAIGN', { end_time: { after_value: '1801436340000' } }, { event_at: '2026-12-24T09:00:00.000Z' }), log('lx', 'c1', 'CAMPAIGN', undefined, { action: 'CREATED', event_at: '2026-12-01T09:00:00.000Z' })],
    s1: [log('l2', 's1', 'AD_SQUAD', { bid_micro: { before_value: '868402', after_value: '876174' } }, { event_at: '2026-12-25T15:00:00.000Z' })],
    d1: [log('l3', 'd1', 'AD', undefined, { action: 'CREATED', email: undefined, app_name: undefined, event_at: '2026-12-23T09:00:00.000Z' })],
  });
  expect(await own.run()).toEqual({ time_zone: 'Europe/Berlin', since: '2026-12-19 11:00', until: '2026-12-26 11:00', truncated: false, changes: [
    { time: '2026-12-25 16:00', by: 'honey.badger@example.com', with: 'Honey badger App', object: 'ad squad', change: 'Ad squad changed: bid', before: '0.868402 EUR', after: '0.876174 EUR', id: 's1', name: 'Badger s1' },
    { time: '2026-12-25 15:48', by: 'honey.badger@example.com', with: 'Honey badger App', object: 'campaign', change: 'Campaign changed: status', before: 'Active', after: 'Paused', id: 'c1', name: 'Badger c1' },
    { time: '2026-12-24 10:00', by: 'honey.badger@example.com', with: 'Honey badger App', object: 'campaign', change: 'Campaign changed: end time', after: '2027-01-31 23:59', id: 'c1', name: 'Badger c1' },
    { time: '2026-12-23 10:00', by: 'user-1', object: 'ad', change: 'Ad created', id: 'd1', name: 'Badger d1' },
  ] });
  // Nothing was updated in the old campaign and creative.
  expect(own.logged()).toEqual(['campaigns/c1/external_changelogs', 'adsquads/s1/external_changelogs', 'ads/d1/external_changelogs']);
});

it('shows a target return on ad spend as a ratio, not as money', async () => {
  const own = setup({ s1: [log('l1', 's1', 'AD_SQUAD', { roas_value_micro: { before_value: '2000000', after_value: '3500000' } })] });
  expect((await own.run()).changes).toMatchObject([{ change: 'Ad squad changed: roas value', before: '2', after: '3.5' }]);
});

it('reads one campaign with what is inside, and refuses one of another account', async () => {
  const own = setup({ c1: [paused] });
  await own.run({ campaign_id: 'c1' });
  expect(own.logged()).toEqual(['campaigns/c1/external_changelogs', 'adsquads/s1/external_changelogs', 'ads/d1/external_changelogs']);
  own.calls.length = 0;
  await own.run({ ad_id: 'd1' });
  expect(own.logged()).toEqual(['ads/d1/external_changelogs']);
  own.calls.length = 0;
  await expect(own.run({ campaign_id: 'c9' })).rejects.toThrow('account ownership mismatch');
  expect(own.logged()).toEqual([]);
  expect(own.tool.input.safeParse({ account_id: 'a1', campaign_id: 'c1', ad_id: 'd1' }).success).toBe(false);
});

it('asks for a smaller question before it sends hundreds of requests', async () => {
  const own = setup({}, { 'adaccounts/a1/ads': Array.from({ length: 201 }, (_, index) => ({ id: `d${index}`, ad_squad_id: 's1', updated_at: '2026-12-25T14:48:00.991Z' })) });
  await expect(own.run()).rejects.toThrow('203 objects changed in this period');
  expect(own.logged()).toEqual([]);
});

it('reads on without repeating or skipping, also when new changes arrive', async () => {
  const logs: { c1: Row[] } = { c1: Array.from({ length: 7 }, (_, index) => ({ ...paused, id: `l${index}`, name: String(index) })) }, own = setup(logs), first = await own.run({ limit: 5 });
  vi.setSystemTime(Date.now() + 60_000);
  logs.c1.unshift({ ...paused, id: 'new', name: 'new', event_at: '2026-12-26T10:00:30.000Z' });
  const second = await own.run({ limit: 5, cursor: first.next_cursor });
  expect([...first.changes, ...second.changes].map(change => change.name)).toEqual(['0', '1', '2', '3', '4', '5', '6']);
  expect(second.truncated).toBe(false);
  await expect(own.run({ cursor: '1798279200.x' })).rejects.toThrow('does not belong to snapchat_change_history');
});
