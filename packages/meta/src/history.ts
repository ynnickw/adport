import { AdportError, type AnyToolDefinition, asRecord as object, defineTool, type HistoryChange, historyInput, historyOutput, historyResult, historyTime, historyWindow } from '@adport/core';
import { z } from 'zod';
import { readable } from './audience-review.js';
import { MetaGraphClient, normalizeAccountId, text, type Row } from './client.js';
import { EXISTING_AD_SETS, OFFSET_ONE_CURRENCIES } from './plan.js';
import type { MetaAdsProvider } from './provider.js';
import { accountTimeZone } from './schedule.js';

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

const PAGE = 200, MAX_PAGES = 10, MAX_TEXT = 400;
/** Meta's own filter values, behind names people use. */
const KINDS = { status: 'STATUS', budget: 'BUDGET', bidding: 'BID', targeting: 'TARGETING', dates: 'DATE', audiences: 'AUDIENCE', campaigns: 'CAMPAIGN', ad_sets: 'AD_SET', ads: 'AD', account: 'ACCOUNT' } as const;
/** Meta still uses the names its levels had before 2014. */
const OBJECTS: Record<string, string> = { CAMPAIGN_GROUP: 'campaign', CAMPAIGN: 'ad set', ADGROUP: 'ad', ACCOUNT: 'account' };
const APPS: Record<string, string> = { 'Power Editor': 'Ads Manager' };
const STATUSES: Record<string, string> = { Inactive: 'Paused', 'Permanently Removed': 'Deleted', 'Pending Process': 'Being processed' };

const id = z.string().regex(/^\d+$/);
const input = z.object({
  account_id: z.string().regex(/^(act_)?\d+$/), ...historyInput,
  campaign_id: id.optional().describe('This campaign with its ad sets and ads'),
  ad_set_id: id.optional().describe('This ad set with its ads'),
  ad_id: id.optional(),
  kind: z.enum(Object.keys(KINDS) as [keyof typeof KINDS, ...Array<keyof typeof KINDS>]).optional(),
  include_automatic: z.boolean().default(false).describe('Also events Meta triggers itself, such as billing, ad reviews and first delivery'),
}).refine(value => [value.campaign_id, value.ad_set_id, value.ad_id].filter(Boolean).length < 2, 'Choose one of campaign_id, ad_set_id and ad_id');
const output = historyOutput.extend({ automatic_hidden: z.number().int().nonnegative().optional() });

/**
 * The account's activity log. Reference and Business SDK v27.0.2 checked on 2026-12-23, and 344 events of a live account read
 * the same day. Meta reads a time without an offset in its own time zone, so requests carry Unix times.
 */
export async function changeHistory(client: MetaGraphClient, query: z.infer<typeof input>): Promise<z.infer<typeof output>> {
  const act = normalizeAccountId(query.account_id), timeZone = await accountTimeZone(client, act), window = historyWindow('meta_change_history', query, timeZone);
  const resumed = window.position ? /^(\d{1,3})\.(.*)$/s.exec(window.position) : undefined;
  if (resumed === null) throw new AdportError('INVALID_INPUT', 'This cursor does not belong to meta_change_history.');

  const inside = await family(client, query), changes: HistoryChange[] = [];
  let after = resumed?.[2] ?? '', skip = Number(resumed?.[1] ?? 0), hidden = 0, next: string | undefined;
  const params = { fields: 'event_type,translated_event_type,event_time,actor_id,actor_name,application_name,object_id,object_name,object_type,extra_data', limit: String(PAGE), since: String(window.since), until: String(window.until),
    ...(query.kind ? { category: KINDS[query.kind] } : {}), ...(query.ad_id ? { oid: query.ad_id } : {}) };
  for (let page = 1; ; page++) {
    const { rows, next_cursor } = await client.getPage<Row>(`act_${act}/activities`, { ...params, ...(after ? { after } : {}) });
    for (const [index, row] of rows.entries()) {
      if (index < skip) continue;
      const details = parse(row.extra_data);
      if (inside && !inside.has(text(row.object_id)) && !(text(row.object_type) === 'ADGROUP' && inside.has(text(details.campaign_id)))) continue;
      if (!query.include_automatic && text(row.actor_id) === '0') { hidden++; continue; }
      if (changes.length === query.limit) { next = window.cursor(`${index}.${after}`); break; }
      changes.push(shown(row, details, timeZone));
    }
    if (next || !next_cursor) break;
    after = next_cursor; skip = 0;
    if (page === MAX_PAGES) { next = window.cursor(`0.${after}`); break; }
  }
  return { ...historyResult(changes, next, window, timeZone), ...(hidden ? { automatic_hidden: hidden } : {}) };
}

/** Meta filters by one object only, so a campaign is widened to its ad sets. Meta does not list deleted ones. */
async function family(client: MetaGraphClient, { campaign_id, ad_set_id }: z.infer<typeof input>): Promise<Set<string> | undefined> {
  if (ad_set_id) return new Set([ad_set_id]);
  if (!campaign_id) return undefined;
  const adSets = await client.getPaged<Row>(`${campaign_id}/adsets`, { fields: 'id', limit: '200', effective_status: EXISTING_AD_SETS }, 1000);
  return new Set([campaign_id, ...adSets.map(row => text(row.id))]);
}

/** Object IDs in these details are JSON numbers too large for JavaScript. */
function parse(value: unknown): Row {
  try { return object(typeof value === 'string' ? JSON.parse(value.replace(/([:[,]\s*)(\d{16,})(?=\s*[,}\]])/g, '$1"$2"')) : value); } catch { return {}; }
}

function shown(row: Row, details: Row, timeZone: string): HistoryChange {
  const kind = text(row.object_type), app = text(row.application_name), at = Date.parse(text(row.event_time).replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
  const [before, after] = sides(text(row.event_type), details);
  return {
    time: Number.isNaN(at) ? text(row.event_time) : historyTime(at, timeZone), by: text(row.actor_id) === '0' ? 'Meta' : text(row.actor_name) || 'Unknown', ...(app ? { with: APPS[app] ?? app } : {}),
    change: text(row.translated_event_type) || readable(text(row.event_type)),
    ...(kind ? { object: OBJECTS[kind] ?? readable(kind).toLowerCase() } : {}), ...(text(row.object_id) ? { id: text(row.object_id) } : {}), ...(text(row.object_name) ? { name: text(row.object_name) } : {}),
    ...(before ? { before } : {}), ...(after ? { after } : {}),
  };
}

function sides(event: string, details: Row): [string, string] {
  if (/user_(?:to|from)_role$/.test(event)) return ['', [text(details.user_name) || text(details.user_id), text(details.new_value)].filter(Boolean).join(', ')];
  let before = lines(details.old_value, details), after = lines(details.new_value, details);
  // Targeting and creatives come complete each time. Only what differs is of interest.
  if (before.length > 1 && after.length > 1) { const old = new Set(before), current = new Set(after); before = before.filter(line => !current.has(line)); after = after.filter(line => !old.has(line)); }
  const join = (values: string[]) => { const all = values.join('; '); return all.length > MAX_TEXT ? `${all.slice(0, MAX_TEXT)}…` : all; };
  return [join(before), join(after)];
}

function lines(value: unknown, details: Row): string[] {
  if (Array.isArray(value)) return value.flatMap(item => {
    const { content, children } = object(item);
    if (content) return [`${text(content)} ${list(children).map(text).join(', ')}`.trim()];
    // A creative is listed as image link, headline, text and an ID. Links expire and IDs say nothing.
    return typeof item === 'string' && item && !/^(?:https?:\/\/|\d+$)/.test(item) ? [item] : [];
  });
  if (typeof value === 'object' && value !== null) {
    const part = value as Row;
    if (part.type === 'payment_amount') return [money(part.new_value ?? part.old_value, part.currency, text(part.additional_value))].filter(Boolean);
    if ('time_start' in part || 'time_stop' in part) return [`${text(part.time_start) || 'Right away'} to ${text(part.time_stop) || 'no end date'}`];
    return [];
  }
  const plain = text(value);
  if (!plain) return [];
  if (details.type === 'payment_amount') return [money(value, details.currency, '')];
  const cap = object(details.additional_value), limit = details.type === 'bid_type' ? money(value === details.new_value ? cap.new_value : cap.old_value, cap.currency, '') : '';
  return [`${STATUSES[plain] ?? (/^[A-Z][A-Z0-9_]+$/.test(plain) && plain.includes('_') ? readable(plain) : plain)}${limit ? `, ${limit}` : ''}`];
}

function money(amount: unknown, currency: unknown, period: string): string {
  if (typeof amount !== 'number' && !/^\d+$/.test(text(amount))) return '';
  const code = text(currency), whole = OFFSET_ONE_CURRENCIES.has(code);
  return `${(Number(amount) / (whole ? 1 : 100)).toFixed(whole ? 0 : 2)} ${code}${period ? ` ${period.toLowerCase()}` : ''}`.trim();
}

export function metaHistoryTools(provider: MetaAdsProvider): AnyToolDefinition[] {
  return [defineTool({ name: 'meta_change_history', namespace: 'meta', catalog: { category: 'reporting', exposure: 'standard' }, annotations: { readOnly: true }, input, output,
    description: 'Show who changed what in a Meta ad account, when and with which app, including changes made outside Adport. Newest first, with the value before and after. Use it to explain a sudden change in results.',
    handler: query => provider.changeHistory(query) })];
}
