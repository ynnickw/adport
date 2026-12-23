import { AdportError, defineTool, type AnyToolDefinition } from '@adport/core';
import { z } from 'zod';
import type { MicrosoftAdsProvider } from './provider.js';

type Row = Record<string, string>;
export const HISTORY_COLUMNS = ['DateTime', 'ChangedBy', 'Tool', 'ItemChanged', 'HowChanged', 'AttributeChanged', 'OldValue', 'NewValue', 'EntityId', 'EntityName', 'CampaignId', 'CampaignName', 'AdGroupId', 'AdGroupName'];
const DAY_MS = 86_400_000, MAX_TEXT = 400;
/** Microsoft writes this as the attribute when a whole object was added or removed. */
const WHOLE = 'None';
const STATUS_VERBS: Record<string, string> = { Active: 'enabled', 'Not paused': 'enabled', Paused: 'paused' };
const KINDS: Record<string, (line: Line) => boolean> = {
  campaigns: line => line.object === 'Campaign', budget: line => line.object === 'Budget' || has(line, /budget/i), ad_groups: line => line.object === 'Ad group',
  ads: line => line.object === 'Ad', keywords: line => /keyword/i.test(line.object) || has(line, /keyword/i),
  other: line => !['campaigns', 'budget', 'ad_groups', 'ads', 'keywords'].some(kind => KINDS[kind]!(line)),
};
const has = (line: Line, pattern: RegExp) => [...line.parts.keys()].some(name => pattern.test(name));

const id = z.string().regex(/^[1-9]\d{0,19}$/);
const input = z.object({
  account_id: id,
  since: z.iso.date().optional().describe('First day. Seven days ago when omitted'),
  until: z.iso.date().optional().describe('Last day, included. Today when omitted'),
  campaign_id: id.optional().describe('This campaign with its ad groups, ads and keywords'),
  ad_group_id: id.optional().describe('This ad group with its ads and keywords'),
  kind: z.enum(['campaigns', 'budget', 'ad_groups', 'ads', 'keywords', 'other']).optional().describe('keywords includes negative keywords'),
  limit: z.number().int().min(1).max(200).default(50),
  cursor: z.string().max(100).optional(),
}).refine(value => !(value.campaign_id && value.ad_group_id), 'Choose campaign_id or ad_group_id');
const change = z.object({
  time: z.string(), by: z.string(), with: z.string().optional(), change: z.string(), object: z.string(), id: z.string().optional(), name: z.string().optional(),
  campaign: z.string().optional(), ad_group: z.string().optional(), before: z.string().optional(), after: z.string().optional(),
});
type Change = z.infer<typeof change>;
const output = z.object({ changes: z.array(change), time_zone: z.string().optional(), since: z.string(), until: z.string(), truncated: z.boolean(), next_cursor: z.string().optional() });
export type MicrosoftHistoryQuery = z.infer<typeof input>;

const CURSOR = /^(\d{4}-\d\d-\d\d)\|(\d{4}-\d\d-\d\d)\|(\d{4}-\d\d-\d\d \d\d:\d\d)\|(\d{1,6})$/;
const day = (at: number) => new Date(at).toISOString().slice(0, 10);

/**
 * SearchCampaignChangeHistoryReportRequest of the Reporting API v13. Reference read on 2026-12-23, and the columns, values
 * and time zone checked the same day with the history of a live test account.
 */
export async function changeHistory(report: (since: string, until: string) => Promise<string[][]>, currency: string, query: MicrosoftHistoryQuery): Promise<z.infer<typeof output>> {
  const resumed = query.cursor === undefined ? undefined : CURSOR.exec(query.cursor);
  if (resumed === null) throw new AdportError('INVALID_INPUT', 'This cursor does not belong to microsoft_change_history.');
  // Somewhere it is already tomorrow. Microsoft accepts that day and returns what there is.
  const now = Date.now(), tomorrow = day(now + DAY_MS), since = resumed?.[1] ?? query.since ?? day(now - 7 * DAY_MS), until = resumed?.[2] ?? query.until ?? day(now), last = query.until || resumed ? until : tomorrow;
  if (since > until || since > tomorrow) throw new AdportError('INVALID_INPUT', 'since must not be after until, or in the future.');
  const table = await report(since, last < tomorrow ? last : tomorrow), start = table.findIndex(cells => cells[0] === 'DateTime'), header = table[start] ?? [];
  if (table.length && start < 0) throw new AdportError('PROVIDER_ERROR', 'Microsoft returned a change history that Adport cannot read.');
  const zone = table.slice(0, Math.max(start, 0)).map(cells => /^Time Zone: (.+)$/.exec(cells[0] ?? '')?.[1]).find(Boolean);
  const rows = table.slice(start + 1).filter(cells => cells.length === header.length).map(cells => Object.fromEntries(header.map((name, index) => [name, cells[index]!.trim()])));
  const all = lines(rows.filter(row => (!query.campaign_id || row.CampaignId === query.campaign_id) && (!query.ad_group_id || row.AdGroupId === query.ad_group_id))).filter(line => !query.kind || KINDS[query.kind]!(line));
  // Several changes can share one minute, so the cursor also counts how many of them were shown.
  const shown = Number(resumed?.[4] ?? 0), rest = resumed ? all.filter(line => line.time <= resumed[3]!).slice(shown) : all, page = rest.slice(0, query.limit), end = page.at(-1)?.time;
  const next = rest.length > page.length ? `${since}|${last}|${end}|${page.filter(line => line.time === end).length + (end === resumed?.[3] ? shown : 0)}` : undefined;
  return { changes: page.map(line => written(line, currency)), ...(zone ? { time_zone: zone } : {}), since, until: until < tomorrow ? until : day(now), truncated: Boolean(next), ...(next ? { next_cursor: next } : {}) };
}

type Verb = 'removed' | 'changed' | 'added';
interface Line { time: string; by: string; tool: string; object: string; verb: Verb; id: string; name: string; campaign: string; group: string; parts: Map<string, { before: string[]; after: string[] }> }
const ORDER: readonly Verb[] = ['removed', 'changed', 'added'];

/** Microsoft writes one row per value. A new ad with ten headlines takes twelve rows, and people expect one line. */
function lines(rows: Row[]): Line[] {
  const removes = (row: Row) => /^(?:removed|deleted)$/i.test(row.HowChanged!), adds = (row: Row) => /^added$/i.test(row.HowChanged!);
  // The headlines of an ad come as their own kind of object with the ID of the ad.
  const object = (row: Row) => / ad$/i.test(row.ItemChanged!) ? 'Ad' : row.ItemChanged!;
  const place = (row: Row) => [row.DateTime, row.ChangedBy, row.Tool, object(row), row.EntityId, row.CampaignId, row.AdGroupId].join('\n');
  const whole = new Set(rows.filter(row => row.AttributeChanged === WHOLE).map(row => `${place(row)}\n${adds(row)}`)), found = new Map<string, Line>();
  for (const row of rows) {
    const attribute = row.AttributeChanged!, deleted = attribute === 'Status' && /^deleted$/i.test(row.NewValue!), part = attribute === WHOLE || deleted ? undefined : attribute;
    // Says "None" for every headline that is not pinned.
    if (/pin type$/i.test(attribute) && [row.OldValue, row.NewValue].every(value => !value || value === 'None')) continue;
    const verb: Verb = deleted || removes(row) && whole.has(`${place(row)}\nfalse`) ? 'removed' : adds(row) && whole.has(`${place(row)}\ntrue`) ? 'added' : 'changed';
    // Two changes of one setting in the same minute are two lines.
    let round = 0, line: Line | undefined;
    const key = () => `${place(row)}\n${verb}\n${round}`;
    while ((line = found.get(key())) && part && !adds(row) && !removes(row) && line.parts.has(part)) round++;
    if (!line) found.set(key(), line = { time: time(row.DateTime!), by: row.ChangedBy!, tool: row.Tool!, object: object(row), verb, id: row.EntityId!, name: '', campaign: row.CampaignName!, group: row.AdGroupName!, parts: new Map() });
    if (object(row) === row.ItemChanged && !/\{[^}]*\}$/.test(row.EntityName!)) line.name ||= row.EntityName!;
    if (!part) continue;
    const values = line.parts.get(part) ?? { before: [], after: [] };
    if (row.OldValue) values.before.push(row.OldValue);
    if (row.NewValue) values.after.push(row.NewValue);
    line.parts.set(part, values);
  }
  const rank = (line: Line) => `${ORDER.indexOf(line.verb)} ${line.object} ${line.id} ${line.campaign} ${line.group}`;
  return [...found.values()].sort((a, b) => a.time === b.time ? rank(a).localeCompare(rank(b)) : a.time < b.time ? 1 : -1);
}

function time(value: string): string {
  const match = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d:\d\d)/.exec(value);
  if (!match) throw new AdportError('PROVIDER_ERROR', 'Microsoft returned a change without a readable time.');
  return `${match[3]}-${match[1]}-${match[2]} ${match[4]}`;
}

function written(line: Line, currency: string): Change {
  const { object, verb, name, campaign, group } = line, names = [...line.parts.keys()], only = names.length === 1 && /^(?:pause )?status$/i.test(names[0]!) ? STATUS_VERBS[line.parts.get(names[0]!)!.after[0] ?? ''] : undefined;
  const labels = names.map(value => value.replace(/\b[A-Z][a-z]*\b/g, word => word.toLowerCase()));
  const side = (key: 'before' | 'after') => {
    const all = [...line.parts].flatMap(([attribute, values]) => values[key].length ? [`${names.length > 1 || verb !== 'changed' ? `${attribute}: ` : ''}${values[key].map(value => readable(attribute, value, currency)).join(' / ')}`] : []).join('; ');
    return all.length > MAX_TEXT ? `${all.slice(0, MAX_TEXT)}…` : all;
  };
  const before = side('before'), after = side('after');
  return {
    time: line.time, by: line.by === 'Administrator' ? 'Microsoft' : line.by || 'Unknown', ...(line.tool && line.tool !== 'Other' ? { with: line.tool } : {}),
    change: `${object} ${only ?? verb}${verb === 'changed' && !only && labels.length && labels.length < 5 ? `: ${labels.join(', ')}` : ''}`, object: object.toLowerCase(), ...(line.id ? { id: line.id } : {}), ...(name ? { name } : {}),
    ...(campaign && object !== 'Campaign' ? { campaign } : {}), ...(group && object !== 'Ad group' ? { ad_group: group } : {}), ...(before ? { before } : {}), ...(after ? { after } : {}),
  };
}

function readable(attribute: string, value: string, currency: string): string {
  if (/^-?\d+(?:\.\d+)?$/.test(value)) {
    if (/\b(?:bid|budget|budget amount)$/i.test(attribute)) return `${Number(value).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 6, useGrouping: false })} ${currency}`.trim();
    if (/adjustment$/i.test(attribute)) return `${Number(value)}%`;
  }
  if (/date$/i.test(attribute)) return value.replace(/^(\d\d)\/(\d\d)\/(\d{4})\b/, '$3-$1-$2').replace(/ (?:00:00:00|23:59:59)$/, '');
  // Targeting comes as "Smartphones|-20%" or "20|kilometers|Berlin|0%". Ad copy can contain the same sign.
  return /\|-?\d+(?:\.\d+)?%$/.test(value) ? value.replace(/^(\d+(?:\.\d+)?)\|(?=kilometers|miles)/, '$1 ').replaceAll('|', ', ') : value;
}

export function microsoftHistoryTools(provider: MicrosoftAdsProvider): AnyToolDefinition[] {
  return [defineTool({ name: 'microsoft_change_history', namespace: 'microsoft', catalog: { category: 'reporting', exposure: 'standard' }, annotations: { readOnly: true }, input, output,
    description: 'Show who changed what in a Microsoft Advertising account, when and with which tool, including changes made outside Adport. Newest first, with the value before and after. Times are in the time zone of the campaign. New changes take about an hour to appear. Use it to explain a sudden change in results.',
    handler: query => provider.changeHistory(query) })];
}
