import { AdportError, defineTool, historyDetails, historyInput, historyOutput, historyPage, historyTime, historyWindow, knownTimeZone, type AnyToolDefinition, type HistoryChange, type HistoryResult } from '@adport/core';
import { z } from 'zod';
import type { SnapchatAdsClient } from './client.js';
import type { SnapchatCreativeService } from './creatives.js';
import type { SnapchatAdsProvider } from './provider.js';
import { accountSchema, snapchatId } from './schemas.js';

/** Snapchat keeps one log per object, so a whole account takes one request for each object that changed. */
const MAX_OBJECTS = 200, AT_ONCE = 5, PAGE = '50';
const SCOPES = [['campaign_id', 'campaigns'], ['ad_squad_id', 'adsquads'], ['ad_id', 'ads'], ['creative_id', 'creatives']] as const;
type Entity = typeof SCOPES[number][1];
const SINGULAR = { campaigns: 'campaign', adsquads: 'adsquad', ads: 'ad', creatives: 'creative' } as const;
const input = z.object({
  account_id: snapchatId, ...historyInput,
  campaign_id: snapchatId.optional().describe('This campaign with its ad squads and ads'),
  ad_squad_id: snapchatId.optional().describe('This ad squad with its ads'),
  ad_id: snapchatId.optional(), creative_id: snapchatId.optional(),
}).refine(value => SCOPES.filter(([key]) => value[key]).length < 2, 'Choose one of campaign_id, ad_squad_id, ad_id and creative_id');
export type SnapchatHistoryQuery = z.infer<typeof input>;

const objectSchema = z.looseObject({ id: snapchatId, updated_at: z.string().optional() });
const logSchema = z.looseObject({
  id: z.string(), name: z.string().nullish(), action: z.string(), user_id: z.string().nullish(), email: z.string().nullish(), event_at: z.string(), app_name: z.string().nullish(),
  entity_id: z.string(), entity_type: z.string(), update_value_records: z.record(z.string(), z.looseObject({ before_value: z.string().nullish(), after_value: z.string().nullish() })).nullish(),
});

/** GET {entity}/{id}/external_changelogs, https://developers.snap.com/api/marketing-api/Ads-API/audit-logs, read on 2026-12-26. */
export async function changeHistory(client: SnapchatAdsClient, creatives: SnapchatCreativeService, query: SnapchatHistoryQuery): Promise<HistoryResult> {
  const account = (await client.collection(`adaccounts/${query.account_id}`, 'adaccounts', 'adaccount', accountSchema)).find(row => row.id === query.account_id);
  if (!account) throw new AdportError('PROVIDER_ERROR', 'snapchat: requested account missing from response');
  const timeZone = knownTimeZone(account.timezone), window = historyWindow('snapchat_change_history', query, timeZone);
  const objects = await changed(client, creatives, query, window.since * 1000), logs: Array<z.infer<typeof logSchema>> = [];
  if (objects.length > MAX_OBJECTS) throw new AdportError('INVALID_INPUT', `${objects.length} objects changed in this period, and Snapchat keeps a log for each of them. Choose a later since or one campaign_id.`);
  for (let index = 0; index < objects.length; index += AT_ONCE) {
    logs.push(...(await Promise.all(objects.slice(index, index + AT_ONCE).map(({ entity, id }) => client.collection(`${entity}/${id}/external_changelogs`, 'changelogs', 'changelog', logSchema, { limit: PAGE })))).flat());
  }
  const rows = logs.map(log => ({ log, at: Date.parse(log.event_at) })).filter(({ at }) => at >= window.since * 1000 && at < window.until * 1000)
    .sort((a, b) => b.at - a.at || a.log.id.localeCompare(b.log.id)).map(({ log, at }) => shown(log, at, timeZone, account.currency));
  return historyPage('snapchat_change_history', rows, query.limit, window, timeZone);
}

/** Objects that were not updated since then have nothing new in their log. Snapchat does not list deleted ones. */
async function changed(client: SnapchatAdsClient, creatives: SnapchatCreativeService, query: SnapchatHistoryQuery, since: number): Promise<Array<{ entity: Entity; id: string }>> {
  const scope = SCOPES.find(([key]) => query[key]), id = scope && query[scope[0]]!;
  // Fails for an object of another account.
  if (scope) await creatives.owned(query.account_id, scope[1], id!);
  const parent = scope ? `${scope[1]}/${id}` : `adaccounts/${query.account_id}`;
  const inside: Entity[] = !scope ? ['campaigns', 'adsquads', 'ads', 'creatives'] : scope[1] === 'campaigns' ? ['adsquads', 'ads'] : scope[1] === 'adsquads' ? ['ads'] : [];
  const found = await Promise.all(inside.map(async entity => (await client.collection(`${parent}/${entity}`, entity, SINGULAR[entity], objectSchema, { limit: '1000' }))
    .filter(row => !row.updated_at || !(Date.parse(row.updated_at) < since)).map(row => ({ entity, id: row.id }))));
  return [...(scope ? [{ entity: scope[1], id: id! }] : []), ...found.flat()];
}

/** A target such as 2.5, in millionths like the amounts but without a currency. Snapchat retired it in 2025, old logs still have it. */
const ROAS = 'roas_value_micro';
const VERBS: Record<string, string> = { CREATED: 'created', UPDATED: 'changed', DELETED: 'deleted' };
function shown(log: z.infer<typeof logSchema>, at: number, timeZone: string, currency: string): HistoryChange {
  const object = log.entity_type.replaceAll('_', ' ').toLowerCase();
  const fields = Object.entries(log.update_value_records ?? {}).map(([name, { before_value, after_value }]) => {
    const [before, after] = [before_value, after_value].map(text => {
      const value = parsed(text);
      return name === ROAS && typeof value === 'number' ? value / 1_000_000 : value;
    });
    return { name, before, after };
  });
  return {
    time: historyTime(at, timeZone), by: log.email || log.user_id || 'Unknown', ...(log.app_name ? { with: log.app_name } : {}), object,
    ...historyDetails(object, VERBS[log.action] ?? log.action.toLowerCase(), fields, { timeZone, currency, isMoney: path => path.at(-1) !== ROAS && /_micros?$/.test(path.at(-1)!) }),
    id: log.entity_id, ...(log.name ? { name: log.name } : {}),
  };
}

/** Every value is JSON in a string, such as "\"ACTIVE\"" or "868402". */
function parsed(text: string | null | undefined): unknown {
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { return text; }
}

export function snapchatHistoryTools(provider: SnapchatAdsProvider): AnyToolDefinition[] {
  return [defineTool({ name: 'snapchat_change_history', namespace: 'snapchat', catalog: { category: 'reporting', exposure: 'standard' }, annotations: { readOnly: true }, input, output: historyOutput,
    description: 'Show who changed what in a Snapchat ad account, when and with which app, including changes made outside Adport. Newest first, with the value before and after. Deleted objects are missing, because Snapchat no longer returns them. Use it to explain a sudden change in results.',
    handler: query => provider.changeHistory(query) })];
}
