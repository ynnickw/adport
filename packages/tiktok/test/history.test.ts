import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TikTokClient } from '../src/client.js';
import { changeHistory } from '../src/history.js';
import { TikTokAdsProvider } from '../src/provider.js';
import { tiktokTools } from '../src/tools.js';

// The file has the form of the example at https://business-api.tiktok.com/portal/docs?id=1739924165710849, read on 2026-12-26.
type Row = Record<string, unknown>;
const HEAD = String.raw`Budget changes,2\r\nBid changes,0\r\nStatus changes,0\r\n\r\nTime,log_object_type,Object ID,Object,Operator,Source,App ID,Activity details`;
const line = (time: string, kind: string, id: string, object: string, details: string) => String.raw`\r\n${time},${kind},${id},${object},m**********t@example.com,Marketing API,77,"${details.replaceAll('"', '""')}"`;
const wrapped = (...lines: string[]) => `{'file_data': b'${HEAD}${lines.join('')}\\r\\n', 'file_name': 'log.csv'}`;
const BUDGET = String.raw`[{"action": "Change ", "name": "Budget", "before_after": [{"before": "b\'50.00 USD\'", "after": "b\'20.00 USD\'"}]}]`;
const budget = line('2026-12-25 15:20', 'Ad group', '30', 'Budget & Schedule', BUDGET);

function setup(changelog: string, statuses = ['SUCCESS']) {
  const calls: Array<{ path: string; query: Record<string, string>; body?: Row }> = [];
  const client = new TikTokClient({ accessToken: 'test', appId: '1', secret: 's' }, (async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw)), path = url.pathname.replace('/open_api/v1.3/', '').replace(/\/$/, ''), query = Object.fromEntries(url.searchParams);
    calls.push({ path, query, ...(init.body ? { body: JSON.parse(String(init.body)) as Row } : {}) });
    const data = path === 'advertiser/info' ? { list: [{ advertiser_id: '1234', name: 'Example', currency: 'USD', timezone: 'Etc/GMT-1', display_timezone: 'Europe/Berlin' }] }
      : path === 'changelog/task/create' ? { task_id: '6917870916856709125' }
      : path === 'changelog/task/check' ? { status: statuses.length > 1 ? statuses.shift() : statuses[0] }
      : path === 'changelog/task/download' ? { changelog, status: 'SUCCESS' }
      : path === 'adgroup/get' ? { list: [{ adgroup_id: '30' }], page_info: { total_page: 1 } }
      : path === 'ad/get' ? { list: [{ ad_id: '40' }], page_info: { total_page: 1 } } : undefined;
    if (!data) throw new Error(`Unexpected call ${path}`);
    return Response.json({ code: 0, message: 'OK', data });
  }) as typeof fetch), tool = tiktokTools(new TikTokAdsProvider(client, { appId: '1', secret: 's' })).find(item => item.name === 'tiktok_change_history')!;
  const parse = (input: Row = {}) => tool.input.parse({ account_id: '1234', ...input }) as Parameters<typeof changeHistory>[2];
  const run = async (input: Row = {}) => { const result = await tool.handler(parse(input) as never, {} as never); expect(tool.output!.safeParse(result).success).toBe(true); return result as { changes: Row[]; next_cursor?: string } & Row; };
  return { calls, client, parse, run, tool, paths: () => calls.map(call => call.path) };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

it('orders the file, waits for it and names the person, the tool and both values', async () => {
  const own = setup(wrapped(budget));
  expect(await own.run()).toEqual({ time_zone: 'Europe/Berlin', since: '2026-12-19 11:00', until: '2026-12-26 11:00', truncated: false, changes: [
    { time: '2026-12-25 15:20', by: 'm**********t@example.com', with: 'Marketing API', change: 'Budget changed', before: '50.00 USD', after: '20.00 USD', object: 'ad group', id: '30' }] });
  expect(own.paths()).toEqual(['advertiser/info', 'changelog/task/create', 'changelog/task/check', 'changelog/task/download']);
  // A day more on each side, because the docs leave the time zone of the period open.
  expect(own.calls[1]!.body).toEqual({ advertiser_id: '1234', start_time: '2026-12-18 10:00:00', end_time: '2026-12-27 10:00:00', timezone: 'Europe/Berlin' });
  expect(own.calls[3]!.query).toEqual({ advertiser_id: '1234', task_id: '6917870916856709125' });
});

it.each<[string, string, Row]>([
  ['deleted object', '[{"action": "Delete", "name": "Campaign"}]', { change: 'Campaign deleted' }],
  ['new object', '[{"action": "Create", "name": "Ad group"}]', { change: 'Ad group created' }],
  ['name with umlauts and quotes', String.raw`[{"action": "Change ", "name": "Name", "before_after": [{"before": "b\'Fr\\\\xc3\\\\xbchling\'", "after": "b\\"Kim\'s, neu\\""}]}]`, { change: 'Name changed', before: 'Frühling', after: "Kim's, neu" }],
  ['line with several changes', '[{"action": "Change ", "name": "Age", "before_after": [{"before": "18-24", "after": "18-34"}]}, {"action": "Change ", "name": "Gender", "before_after": [{"before": "", "after": "Female"}]}]', { change: 'Age changed, Gender changed', before: 'Age: 18-24', after: 'Age: 18-34; Gender: Female' }],
  // The next three were seen live on 2026-12-26. TikTok leaves out the side without a value.
  ['new object with its status', '[{"action": "Create", "name": "Campaign. Status: Paused"}]', { change: 'Campaign created, status Paused' }],
  ['value that was added', '[{"action": "Change ", "name": "URL (Ad Level)", "before_after": [{"after": "https://adport.dev"}]}]', { change: 'URL (Ad Level) changed', after: 'https://adport.dev' }],
  ['text that was replaced', '[{"action": "Change ", "name": "Text", "before_after": [{"after": "New"}]}, {"action": "Change ", "name": "Text", "before_after": [{"before": "Old"}]}, {"action": "Change ", "name": "Video"}]', { change: 'Text changed, Video changed', before: 'Text: Old', after: 'Text: New' }],
  ['details in another form', 'Reviewed', { change: 'Settings: Reviewed' }],
])('makes a %s readable', async (_name, details, expected) => {
  const [change] = (await setup(wrapped(line('2026-12-25 15:20', 'Ad group', '30', 'Settings', details))).run()).changes;
  expect(change).toMatchObject(expected);
  if (!('before' in expected)) expect(change).not.toHaveProperty('before');
});

it('takes a plain CSV and an empty log, and refuses anything else', async () => {
  const plain = 'Budget changes,1\r\n\r\nTime,log_object_type,Object ID,Object,Operator,Source,App ID,Activity details\r\n2026-12-25 15:20,Campaign,20,Settings,Kim,TikTok Ads Manager,,"[{""action"": ""Create"", ""name"": ""Campaign""}]"\r\n';
  expect((await setup(plain).run()).changes).toMatchObject([{ change: 'Campaign created', id: '20' }]);
  expect((await setup(wrapped().replace('changes,2', 'changes,0')).run()).changes).toEqual([]);
  expect((await setup('').run()).changes).toEqual([]);
  await expect(setup('<html>').run()).rejects.toThrow('cannot read. It starts with: <html>');
});

it('reads the file whichever way TikTok wraps it', async () => {
  const body = `${HEAD}${budget}\\r\\n`;
  for (const changelog of [`{'file_name': 'log.csv', 'file_data': b'${body}'}`, `{"file_data": b'${body}', "file_name": "log.csv"}`, `{'file_data': '${body}', 'file_name': 'log.csv'}`, `{'file_data': b'\\xef\\xbb\\xbf${body.slice(body.indexOf('Time,'))}', 'file_name': 'log.csv'}`])
    expect((await setup(changelog).run()).changes).toMatchObject([{ change: 'Budget changed', id: '30' }]);
});

it('reads the form TikTok sends in practice', async () => {
  // Seen live on 2026-12-26. Changes to the account itself have no object type.
  const body = `${HEAD.replace('log_object_type', 'Object type')}${line('2026-12-23 09:58', '', '1234', 'Settings', BUDGET)}${budget}\\r\\n`;
  for (const text of [body, body.replaceAll('\\', '\\\\')]) {
    const { changes } = await setup(`{'file_data': "b'${text.replaceAll('"', '\\"')}'", 'file_name': 'log.csv'}`).run();
    expect(changes).toMatchObject([{ object: 'ad group', id: '30', before: '50.00 USD', after: '20.00 USD' }, { change: 'Budget changed', id: '1234' }]);
    expect(changes[1]).not.toHaveProperty('object');
  }
});

it('never passes off a file it cannot read as an empty history', async () => {
  const zeros = 'Budget changes,0\r\nBid changes,0\r\nStatus changes,0\r\n';
  expect((await setup(zeros).run()).changes).toEqual([]);
  // The summary counts changes, but the table is missing, renamed or empty.
  await expect(setup(zeros.replace('0', '2')).run()).rejects.toThrow('It starts with: Budget changes,2');
  await expect(setup(wrapped()).run()).rejects.toThrow('cannot read');
  await expect(setup(`${zeros}\r\nDate,Object\r\n2026-12-25,kim@example.com\r\n`).run()).rejects.toThrow(/Date,Object …$/);
});

it('leaves out the extra day, and widens a campaign to what is inside', async () => {
  const lines = [line('2026-12-19 10:59', 'Ad group', '30', 'Budget', BUDGET), budget, line('2026-12-25 16:00', 'Ad', '40', 'Settings', BUDGET), line('2026-12-25 17:00', 'Campaign', '99', 'Settings', BUDGET)], own = setup(wrapped(...lines));
  expect((await own.run()).changes.map(change => change.id)).toEqual(['99', '40', '30']);
  expect((await own.run({ campaign_id: '20' })).changes.map(change => change.id)).toEqual(['40', '30']);
  expect(JSON.parse(own.calls.find(call => call.path === 'ad/get')!.query.filtering!)).toEqual({ campaign_ids: ['20'], primary_status: 'STATUS_ALL' });
  await own.run({ ad_id: '40', kind: 'bidding' });
  expect(own.calls.filter(call => call.body).at(-1)!.body).toMatchObject({ module: 'BIDDING_AND_OPTIMIZATION', object_type: 'AD', object_ids: ['40'] });
  await expect(own.run({ since: '2026-11-01' })).rejects.toThrow('up to 28 days');
  expect(own.tool.input.safeParse({ account_id: '1234', campaign_id: '1', ad_id: '2' }).success).toBe(false);
});

it('reads on in the same file', async () => {
  const own = setup(wrapped(...Array.from({ length: 5 }, (_, index) => line(`2026-12-25 15:0${9 - index}`, 'Ad', String(index), 'Settings', BUDGET)))), first = await own.run({ limit: 3 });
  vi.setSystemTime(Date.now() + 60_000);
  const second = await own.run({ limit: 3, cursor: first.next_cursor });
  expect([...first.changes, ...second.changes].map(change => change.id)).toEqual(['0', '1', '2', '3', '4']);
  expect(second.truncated).toBe(false);
  expect(own.paths().filter(path => path === 'changelog/task/create')).toHaveLength(1);
  await expect(own.run({ cursor: '1798279200.x' })).rejects.toThrow('does not belong to tiktok_change_history');
});

it('hands back a cursor when TikTok needs longer, and says when it failed', async () => {
  const own = setup(wrapped(budget), ['PROCESSING']), pauses: number[] = [];
  const waiting = await changeHistory(own.client, 'Europe/Berlin', own.parse(), async ms => { pauses.push(ms); });
  expect(waiting).toMatchObject({ changes: [], truncated: true, next_cursor: `${Date.UTC(2026, 11, 26, 10) / 1000}.6917870916856709125.0` });
  expect(pauses.reduce((sum, ms) => sum + ms, 0)).toBeLessThan(50_000);
  const later = setup(wrapped(budget));
  expect((await later.run({ cursor: waiting.next_cursor })).changes).toHaveLength(1);
  expect(later.paths()).not.toContain('changelog/task/create');
  await expect(setup('', ['FAILED']).run()).rejects.toThrow('could not prepare');
});

// changelog/task/create allows up to 30 days, v1.3 reference read 2026-12-28.
it('accepts 28 days with the autumn clock change and stays within the 30 days of TikTok', async () => {
  const own = setup(wrapped(budget));
  await own.run({ since: '2026-10-05', until: '2026-11-01' });
  const { start_time, end_time } = own.calls.find(call => call.path === 'changelog/task/create')!.body as Record<string, string>;
  expect([start_time, end_time]).toEqual(['2026-10-03 22:30:00', '2026-11-02 22:30:00']);
});
