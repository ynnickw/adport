import { defineTool, historyDetails, historyInput, historyOutput, historyResult, historyTime, historyWindow, knownTimeZone, type AnyToolDefinition, type HistoryChange, type HistoryResult } from '@adport/core';
import { z } from 'zod';
import type { OpenAIAdsClient } from './client.js';
import type { OpenAIAdsProvider } from './provider.js';
import { listEnvelope, openaiId, type OpenAIAccount } from './schemas.js';

const PAGE = 100;
const input = z.object({
  account_id: openaiId, ...historyInput,
  campaign_id: openaiId.optional().describe('This campaign with its ad groups and ads'),
  ad_group_id: openaiId.optional().describe('This ad group with its ads'),
  ad_id: openaiId.optional(),
}).refine(value => [value.campaign_id, value.ad_group_id, value.ad_id].filter(Boolean).length < 2, 'Choose one of campaign_id, ad_group_id and ad_id');
export type OpenAIHistoryQuery = z.infer<typeof input>;

const logSchema = z.looseObject({
  id: z.string().min(1), actor_id: z.string().nullish(), audit_log_type: z.string(), changes: z.record(z.string(), z.unknown()).nullish(),
  item_name: z.string().nullish(), obj_id: z.string().nullish(), obj_type: z.string().nullish(), ts: z.union([z.number(), z.string()]),
});
const VERBS: Record<string, string> = { create: 'created', update: 'changed', archive: 'archived', pause: 'paused', activate: 'activated', delete: 'deleted', revoke: 'revoked' };

/**
 * GET audit_logs, https://developers.openai.com/ads/api-reference/audit-logs. Read on 2026-12-26 together with 33 entries of a
 * live account. Every entry lists all settings, and those that did not change are null.
 */
export async function changeHistory(client: OpenAIAdsClient, account: OpenAIAccount, query: OpenAIHistoryQuery): Promise<HistoryResult> {
  const timeZone = knownTimeZone(account.timezone), window = historyWindow('openai_change_history', query, timeZone), changes: HistoryChange[] = [];
  const scope = Object.fromEntries((['campaign_id', 'ad_group_id', 'ad_id'] as const).flatMap(key => query[key] ? [[key, query[key]]] : []));
  let after = window.position, more = true;
  while (more && changes.length < query.limit) {
    const page = await client.get('audit_logs', listEnvelope(logSchema), { ...scope, order: 'desc', start_time: String(window.since), end_time: String(window.until), limit: String(Math.min(PAGE, query.limit - changes.length)), ...(after ? { after } : {}) });
    changes.push(...page.data.map(row => shown(row, timeZone, account.currency_code)));
    after = page.data.at(-1)?.id ?? '';
    more = page.has_more && Boolean(after);
  }
  return historyResult(changes, more ? window.cursor(after) : undefined, window, timeZone);
}

function shown(row: z.infer<typeof logSchema>, timeZone: string, currency: string): HistoryChange {
  const [verb = '', ...rest] = row.audit_log_type.split('_'), object = (rest.join(' ') || 'account').replaceAll('api', 'API');
  const fields = Object.entries(row.changes ?? {}).flatMap(([name, value]) => {
    // A file ID says nothing to a person.
    if (name === 'obj_type' || name === 'file_id' || !value || typeof value !== 'object') return [];
    const { before, after } = value as { before?: unknown; after?: unknown };
    const read = name === 'status' ? status : name === 'geographic_targeting' ? places : (side: unknown) => side;
    return [{ name, before: read(before), after: read(after) }];
  });
  return {
    time: historyTime(moment(row.ts), timeZone), by: row.actor_id || 'Unknown', object,
    ...historyDetails(object, VERBS[verb] ?? verb, fields, { timeZone, currency, isMoney: path => /_micros$/.test(path.at(-1)!) || path[0] === 'bidding_config' && path.at(-1) === 'amount' }),
    ...(row.obj_id ? { id: row.obj_id } : {}), ...(row.item_name ? { name: row.item_name } : {}),
  };
}

const moment = (value: string | number): number => /^\d+(?:\.\d+)?$/.test(String(value)) ? Number(value) * 1000 : Date.parse(String(value));
/** Campaigns write { status }, ad groups and ads { type }, and the account the bare word. */
const status = (value: unknown): unknown => value && typeof value === 'object' ? (value as { status?: unknown; type?: unknown }).status ?? (value as { type?: unknown }).type : value;

/** Location IDs are the ones openai_create_campaign takes. A rule for all countries only repeats that nothing is left out. */
function places(value: unknown): unknown {
  const parsed = z.looseObject({ criteria: z.array(z.looseObject({ all_values: z.boolean().nullish(), kind: z.string(), op: z.string(), location_ids: z.array(z.union([z.string(), z.number()])).nullish() })) }).safeParse(value).data;
  if (!parsed) return value;
  const chosen = parsed.criteria.flatMap(({ all_values, kind, op, location_ids }) => all_values || !location_ids?.length ? [] : [`${op === 'in' ? '' : 'not '}${kind} ${location_ids.join(' ')}`]);
  return chosen.length ? chosen : 'everywhere';
}

export function openaiHistoryTools(provider: OpenAIAdsProvider): AnyToolDefinition[] {
  return [defineTool({ name: 'openai_change_history', namespace: 'openai', catalog: { category: 'reporting', exposure: 'standard' }, annotations: { readOnly: true }, input, output: historyOutput,
    description: 'Show what changed in an OpenAI Ads account and when, including changes made outside Adport. Newest first, with the value before and after. OpenAI names people only by ID. Use it to explain a sudden change in results.',
    handler: query => provider.changeHistory(query) })];
}
