import { AdportError, safeJson, csvRows, defineTool, historyInput, historyOutput, historyPage, historyResult, historyTime, historyWindow, knownTimeZone, type AnyToolDefinition, type HistoryChange, type HistoryResult } from '@adport/core';
import { z } from 'zod';
import type { TikTokClient } from './client.js';
import type { TikTokAdsProvider } from './provider.js';

const DAY = 86_400, MAX_DAYS = 28, MAX_REQUEST = 30 * DAY, WAIT_MS = 40_000, MAX_TEXT = 400;
const KINDS = { status: 'STATUS', budget: 'BUDGET', bidding: 'BIDDING_AND_OPTIMIZATION', targeting: 'TARGETING' } as const;
const SCOPES = ['campaign_id', 'ad_group_id', 'ad_id'] as const;
const id = z.string().regex(/^\d+$/);
const input = z.object({
  account_id: id, ...historyInput,
  campaign_id: id.optional().describe('This campaign with its ad groups and ads'),
  ad_group_id: id.optional().describe('This ad group with its ads'),
  ad_id: id.optional(),
  kind: z.enum(Object.keys(KINDS) as [keyof typeof KINDS, ...Array<keyof typeof KINDS>]).optional(),
}).refine(value => SCOPES.filter(key => value[key]).length < 2, 'Choose one of campaign_id, ad_group_id and ad_id');
export type TikTokHistoryQuery = z.infer<typeof input>;

/** The start of the file is what tells its form apart. It can hold a person's address, which stays out. */
const unreadable = (file = '') => {
  const start = file.replace(/\S+@\S+/g, '…').replace(/\s+/g, ' ').trim().slice(0, 160);
  return new AdportError('PROVIDER_ERROR', `TikTok returned a change history that Adport cannot read.${start ? ` It starts with: ${start}` : ''}`);
};

/**
 * TikTok prepares the log as a file: changelog/task/create, check and download, v1.3 docs read on 2026-12-26. The cursor names
 * the finished file, so the next page does not order it again.
 */
export async function changeHistory(client: TikTokClient, timezone: string | undefined, query: TikTokHistoryQuery, wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))): Promise<HistoryResult> {
  const timeZone = knownTimeZone(timezone), window = historyWindow('tiktok_change_history', query, timeZone), advertiser_id = query.account_id;
  const length = window.until - window.since;
  // An hour more, for days that contain the autumn clock change.
  if (length > MAX_DAYS * DAY + 3600) throw new AdportError('INVALID_INPUT', `TikTok returns up to ${MAX_DAYS} days at a time. Choose a later since or an earlier until.`);
  const resumed = window.position ? /^(\d+)\.(\d{1,7})$/.exec(window.position) : undefined;
  if (resumed === null) throw new AdportError('INVALID_INPUT', 'This cursor does not belong to tiktok_change_history.');
  const clock = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 19).replace('T', ' ');
  // The docs do not say in which time zone TikTok reads the period. A day more on each side covers all of them, within the 30 days that TikTok allows.
  const margin = Math.min(DAY, (MAX_REQUEST - length) / 2);
  const task = resumed?.[1] ?? (await client.post<{ task_id?: string | number }>('changelog/task/create', {
    advertiser_id, start_time: clock(window.since - margin), end_time: clock(window.until + margin), timezone: timeZone,
    ...(query.kind ? { module: KINDS[query.kind] } : {}), ...(query.ad_id ? { object_type: 'AD', object_ids: [query.ad_id] } : {}),
  })).task_id;
  if (!task || !/^\d+$/.test(String(task))) throw unreadable();
  const own = { ...window, position: resumed?.[2] ?? '', cursor: (position: string | number) => window.cursor(`${task}.${position}`) };
  for (let waited = 0, pause = 1000; ; waited += pause, pause = Math.min(pause * 2, 8000)) {
    const { status } = await client.get<{ status?: string }>('changelog/task/check', { advertiser_id, task_id: String(task) });
    if (status === 'SUCCESS') break;
    if (status !== 'PROCESSING') throw new AdportError('PROVIDER_ERROR', 'TikTok could not prepare the change history. Try again, or choose fewer days.');
    // Nothing yet, and the cursor picks up the same file.
    if (waited >= WAIT_MS) return historyResult([], own.cursor(own.position || 0), own, timeZone);
    await wait(pause);
  }
  const { changelog } = await client.get<{ changelog?: string }>('changelog/task/download', { advertiser_id, task_id: String(task) });
  if (typeof changelog !== 'string') throw unreadable();
  const from = historyTime(window.since * 1000, timeZone), to = historyTime(window.until * 1000, timeZone);
  const inside = await family(client, query);
  const rows = lines(changelog).filter(row => (!inside || inside.has(row.id ?? '')) && row.time >= from && row.time <= to).sort((a, b) => a.time < b.time ? 1 : a.time > b.time ? -1 : 0);
  return historyPage('tiktok_change_history', rows, query.limit, own, timeZone);
}

/** TikTok filters by IDs of one level only, so a campaign is widened to what is inside, with deleted ones, which TikTok leaves out by default. */
async function family(client: TikTokClient, { account_id, campaign_id, ad_group_id }: TikTokHistoryQuery): Promise<Set<string> | undefined> {
  const parent = campaign_id ?? ad_group_id;
  if (!parent) return undefined;
  const filtering = { ...(campaign_id ? { campaign_ids: [campaign_id] } : { adgroup_ids: [ad_group_id] }), primary_status: 'STATUS_ALL' }, found = new Set([parent]);
  for (const [path, key] of [...(campaign_id ? [['adgroup/get', 'adgroup_id']] : []), ['ad/get', 'ad_id']] as Array<[string, string]>) {
    for (let page = 1, pages = 1; page <= pages; page++) {
      const data = await client.get<{ list?: Array<Record<string, unknown>>; page_info?: { total_page?: number } }>(path, { advertiser_id: account_id, filtering, fields: [key], page, page_size: 1000 });
      for (const row of data.list ?? []) found.add(String(row[key]));
      pages = Math.min(data.page_info?.total_page ?? 1, 20);
    }
  }
  return found;
}

/**
 * The file is a CSV with a summary above the table. TikTok wraps it in the text form of a Python dictionary,
 * {'file_data': b'…', 'file_name': '…'}, and values inside can carry a second b'…'. A live file on 2026-12-26 had the bytes
 * inside a string, "b'…'", and the column "Object type" where the docs show log_object_type.
 */
function lines(changelog: string): HistoryChange[] {
  const wrapped = /(['"])file_data\1\s*:\s*b?(['"])([\s\S]*)\2\s*,\s*(['"])file_name\4/.exec(changelog) ?? /(['"])file_data\1\s*:\s*b?(['"])([\s\S]*)\2\s*\}\s*$/.exec(changelog);
  const outer = wrapped ? pythonText(wrapped[3]!) : changelog, inner = /^\s*b(['"])([\s\S]*)\1\s*$/.exec(outer)?.[2];
  // A text that still has no line break is escaped once more.
  const file = inner === undefined ? outer : /\n/.test(inner) ? inner : pythonText(inner), start = file.search(/^[\s\uFEFF]*"?Time"?,/m);
  const summary = start < 0 ? file : file.slice(0, start), counted = /changes"?,"?[1-9]/i.test(summary);
  // Without any change there may be no table, only a summary full of zeros. Anything else without a table is a form Adport does not know.
  if (start < 0) { if (!counted && !file.replace(/^[^,\r\n]*changes"?,"?0"?,*\s*$/gim, '').trim()) return []; throw unreadable(file); }
  let table: string[][];
  try { table = [...csvRows(Buffer.from(file.slice(start).trim().replace(/\r?\n/g, '\r\n')))]; } catch { throw unreadable(file); }
  const [header, ...rows] = table, column = (...names: string[]) => header!.findIndex(cell => names.includes(cell.trim()));
  const [time, kind, objectId, object, by, source, activity] = [['Time'], ['Object type', 'log_object_type'], ['Object ID'], ['Object'], ['Operator'], ['Source'], ['Activity details']].map(names => column(...names));
  if ([time, kind, activity].some(index => index! < 0) || (counted && !rows.length)) throw unreadable(file);
  const cell = (row: string[], index: number | undefined) => (index !== undefined && index >= 0 ? row[index] ?? '' : '').trim();
  return rows.map(row => {
    const at = cell(row, time).slice(0, 16);
    if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(at)) throw unreadable(file);
    return { time: at, by: cell(row, by) || 'Unknown', ...(cell(row, source) ? { with: cell(row, source) } : {}), ...activities(cell(row, activity), cell(row, object)), ...(cell(row, kind) ? { object: cell(row, kind).toLowerCase() } : {}), ...(cell(row, objectId) ? { id: cell(row, objectId) } : {}) };
  });
}

const activitySchema = z.array(z.looseObject({ action: z.string(), name: z.string().nullish(), before_after: z.array(z.looseObject({ before: z.unknown().optional(), after: z.unknown().optional() })).nullish() }));
const VERBS: Record<string, string> = { change: 'changed', create: 'created', delete: 'deleted', add: 'added', remove: 'removed' };
function activities(text: string, object: string): Pick<HistoryChange, 'change' | 'before' | 'after'> {
  const found = activitySchema.safeParse(safeJson(text)).data;
  if (!found?.length) return { change: [object, text].filter(Boolean).join(': ') || 'Changed' };
  const side = (key: 'before' | 'after') => {
    const all = found.flatMap(item => { const values = (item.before_after ?? []).map(pair => written(pair[key])).filter(Boolean).join(', '); return values ? [`${found.length > 1 && item.name ? `${item.name}: ` : ''}${values}`] : []; }).join('; ');
    return all.length > MAX_TEXT ? `${all.slice(0, MAX_TEXT)}…` : all;
  };
  const before = side('before'), after = side('after');
  const change = [...new Set(found.map(({ action, name }) => {
    // A new object comes as "Campaign. Status: Paused".
    const verb = action.trim().toLowerCase(), [, what, status] = /^(.*?)\. Status: (.+)$/.exec(name?.trim() ?? '') ?? [, name?.trim()];
    return `${what || object} ${VERBS[verb] ?? verb}${status ? `, status ${status}` : ''}`.trim();
  }))].join(', ');
  return { change, ...(before ? { before } : {}), ...(after ? { after } : {}) };
}

function written(value: unknown): string {
  if (typeof value !== 'string') return value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const bytes = /^b(['"])([\s\S]*)\1$/.exec(value);
  return (bytes ? pythonText(bytes[2]!) : value).trim();
}

/** The text of a Python bytes literal. */
function pythonText(literal: string): string {
  const named: Record<string, string> = { n: '\n', r: '\r', t: '\t' }, chunks: Buffer[] = [];
  let last = 0;
  for (const match of literal.matchAll(/\\(?:x([0-9a-fA-F]{2})|([\s\S]))/g)) {
    chunks.push(Buffer.from(literal.slice(last, match.index)), match[1] ? Buffer.from(match[1], 'hex') : Buffer.from(/[nrt]/.test(match[2]!) ? named[match[2]!]! : /[\\'"]/.test(match[2]!) ? match[2]! : `\\${match[2]}`));
    last = match.index + match[0].length;
  }
  return Buffer.concat([...chunks, Buffer.from(literal.slice(last))]).toString('utf8');
}

export function tiktokHistoryTools(provider: TikTokAdsProvider): AnyToolDefinition[] {
  return [defineTool({ name: 'tiktok_change_history', namespace: 'tiktok', catalog: { category: 'reporting', exposure: 'standard' }, annotations: { readOnly: true }, input, output: historyOutput,
    description: `Show who changed what in a TikTok ad account, when and with which tool, including changes made outside Adport. Newest first, with the value before and after, up to ${MAX_DAYS} days at a time. TikTok prepares the list first: if changes is empty and next_cursor is set, call again with it. Use it to explain a sudden change in results.`,
    handler: query => provider.changeHistory(query) })];
}
