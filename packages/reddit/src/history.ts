import { AdportError, defineTool, historyDetails, historyInput, historyOutput, historyResult, historyTime, historyWindow, knownTimeZone, type AnyToolDefinition, type HistoryChange, type HistoryResult } from '@adport/core';
import { z } from 'zod';
import type { RedditAdsClient } from './client.js';
import type { RedditAdsProvider } from './provider.js';
import { redditId } from './schemas.js';

const KINDS = { status: 'STATUS', budget: 'BUDGET', bidding: 'BID', targeting: 'TARGETING', audiences: 'AUDIENCE', campaigns: 'CAMPAIGN', ad_groups: 'AD_GROUP', ads: 'AD', account: 'AD_ACCOUNT' } as const;
const SCOPES = [['campaign_id', 'CAMPAIGN'], ['ad_group_id', 'AD_GROUP'], ['ad_id', 'AD']] as const;
const input = z.object({
  account_id: redditId, ...historyInput,
  campaign_id: redditId.optional().describe('This campaign with its ad groups and ads'),
  ad_group_id: redditId.optional().describe('This ad group with its ads'),
  ad_id: redditId.optional(),
  kind: z.enum(Object.keys(KINDS) as [keyof typeof KINDS, ...Array<keyof typeof KINDS>]).optional(),
}).refine(value => SCOPES.filter(([key]) => value[key]).length < 2, 'Choose one of campaign_id, ad_group_id and ad_id');
export type RedditHistoryQuery = z.infer<typeof input>;

const value = z.string().nullish();
const rowSchema = z.looseObject({
  cause: z.looseObject({ member_id: value, reddit_username: value, email: value, fullname: value, partner_business_name: value, changed_at: z.string() }),
  change: z.looseObject({ after_value: value, before_value: value, entity_id: value, entity_name: value, entity_type: value, field_name: value }),
});
type Row = z.infer<typeof rowSchema>;
const accountSchema = z.looseObject({ currency: value, time_zone_id: value });

/**
 * POST ad_accounts/{id}/history of the Ads API v3, a read. Schema read on 2026-12-26. Reddit writes one row per setting, and asks
 * to follow its next_url as it is, so the cursor holds the query of that address.
 */
export async function changeHistory(client: RedditAdsClient, query: RedditHistoryQuery): Promise<HistoryResult> {
  const account = `ad_accounts/${encodeURIComponent(query.account_id)}`, malformed = () => new AdportError('PROVIDER_ERROR', 'reddit: malformed change history');
  const details = accountSchema.safeParse((await client.get<unknown>(account)).data);
  if (!details.success) throw malformed();
  const timeZone = knownTimeZone(details.data.time_zone_id ?? undefined), window = historyWindow('reddit_change_history', query, timeZone);
  if (window.position && !window.position.startsWith('?')) throw new AdportError('INVALID_INPUT', 'This cursor does not belong to reddit_change_history.');
  const scope = SCOPES.find(([key]) => query[key]), iso = (seconds: number) => new Date(seconds * 1000).toISOString().replace('.000', '');
  const path = `${account}/history`, page = await client.post<unknown>(`${path}${window.position || `?${new URLSearchParams({ 'page.size': String(query.limit) })}`}`, { data: {
    start_time: iso(window.since), end_time: iso(window.until), ...(query.kind ? { change_types: [KINDS[query.kind]] } : {}),
    ...(scope ? { entity_id_filters: [{ entity_ids: [query[scope[0]]], entity_type: scope[1], include_child_entities: true }] } : {}),
  } });
  const rows = z.array(rowSchema).safeParse(page.data);
  if (!rows.success) throw malformed();
  const next = page.pagination?.next_url ? new URL(client.nextUrl(page.pagination.next_url, path)).search : '';
  if (next && next === window.position) throw new AdportError('PROVIDER_ERROR', 'reddit: pagination did not terminate');
  return historyResult(together(rows.data).map(group => shown(group, timeZone, details.data.currency ?? undefined)), next ? window.cursor(next) : undefined, window, timeZone);
}

/** Settings of one object that one person saved at the same moment. */
function together(rows: Row[]): Row[][] {
  const key = ({ cause, change }: Row) => [cause.changed_at, cause.member_id, change.entity_type, change.entity_id].join('\n'), groups: Row[][] = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last && key(last[0]!) === key(row)) last.push(row); else groups.push([row]);
  }
  return groups;
}

function shown(rows: Row[], timeZone: string, currency?: string): HistoryChange {
  const { cause, change } = rows[0]!, at = Date.parse(cause.changed_at), object = (change.entity_type ?? 'account').replaceAll('_', ' ').toLowerCase();
  const fields = rows.flatMap(({ change: { field_name, before_value, after_value } }) => field_name ? [{ name: field_name, before: parsed(before_value), after: parsed(after_value) }] : []);
  // Only a new object had no name before.
  const created = fields.some(field => field.name === 'name' && field.before == null);
  return {
    time: Number.isNaN(at) ? cause.changed_at : historyTime(at, timeZone), by: cause.fullname || cause.reddit_username || cause.email || cause.member_id || 'Unknown', ...(cause.partner_business_name ? { with: cause.partner_business_name } : {}),
    object, ...historyDetails(object, created ? 'created' : 'changed', fields, { timeZone, currency, isMoney: path => /^(?:bid|goal|budget|daily_budget|lifetime_budget|spend_cap)(?:_value|_micros?)?$/.test(path.at(-1)!) }),
    ...(change.entity_id ? { id: change.entity_id } : {}), ...(change.entity_name ? { name: change.entity_name } : {}),
  };
}

/** Lists and targeting come as JSON in a string. */
function parsed(text: string | null | undefined): unknown {
  if (!text || !/^[[{]/.test(text)) return text;
  try { return JSON.parse(text); } catch { return text; }
}

export function redditHistoryTools(provider: RedditAdsProvider): AnyToolDefinition[] {
  return [defineTool({ name: 'reddit_change_history', namespace: 'reddit', catalog: { category: 'reporting', exposure: 'standard' }, annotations: { readOnly: true }, input, output: historyOutput,
    description: 'Show who changed what in a Reddit ad account and when, including changes made outside Adport. Newest first, with the value before and after. Use it to explain a sudden change in results.',
    handler: query => provider.changeHistory(query) })];
}
