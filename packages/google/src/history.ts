import { AdportError, defineTool, type AnyToolDefinition } from '@adport/core';
import { z } from 'zod';
import { normalizeCustomerId, type GoogleAdsRestClient } from './client.js';
import type { GoogleAdsProvider } from './provider.js';

type Row = Record<string, unknown>;
const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
const object = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};

const DAY_MS = 86_400_000, KEPT_DAYS = 30, MAX_TEXT = 400;
const KINDS = {
  campaigns: ['CAMPAIGN'], budget: ['CAMPAIGN_BUDGET'], ad_groups: ['AD_GROUP'], ads: ['AD', 'AD_GROUP_AD'], targeting: ['AD_GROUP_CRITERION', 'CAMPAIGN_CRITERION', 'AD_GROUP_BID_MODIFIER'],
  assets: ['ASSET', 'CUSTOMER_ASSET', 'CAMPAIGN_ASSET', 'AD_GROUP_ASSET', 'ASSET_SET', 'ASSET_SET_ASSET', 'CAMPAIGN_ASSET_SET'],
} as const;
const OBJECTS: Record<string, string> = { AD_GROUP_AD: 'ad', CAMPAIGN_BUDGET: 'budget', AD_GROUP_BID_MODIFIER: 'bid adjustment', AD_GROUP_CRITERION: 'ad group targeting', CAMPAIGN_CRITERION: 'campaign targeting', CUSTOMER_ASSET: 'account asset' };
const CLIENTS: Record<string, string> = {
  GOOGLE_ADS_WEB_CLIENT: 'Google Ads', GOOGLE_ADS_MOBILE_APP: 'Google Ads app', GOOGLE_ADS_API: 'Google Ads API', GOOGLE_ADS_AUTOMATED_RULE: 'Automated rule', GOOGLE_ADS_SCRIPTS: 'Google Ads script', GOOGLE_ADS_BULK_UPLOAD: 'Bulk upload', GOOGLE_ADS_EDITOR: 'Google Ads Editor',
  GOOGLE_ADS_RECOMMENDATIONS: 'Recommendation', GOOGLE_ADS_RECOMMENDATIONS_SUBSCRIPTION: 'Automatically applied recommendation', SEARCH_ADS_360_SYNC: 'Search Ads 360', SEARCH_ADS_360_POST: 'Search Ads 360', INTERNAL_TOOL: 'Google',
};
const AUTOMATIC = new Set(['INTERNAL_TOOL', 'GOOGLE_ADS_RECOMMENDATIONS_SUBSCRIPTION']);
const STATUS_VERBS: Record<string, string> = { ENABLED: 'enabled', PAUSED: 'paused', REMOVED: 'removed' };
/** What names an object or links it to another one, and says nothing about the change. */
const IDENTITY = /^(?:resourceName|id|criterionId|campaign|adGroup|asset|assetSet|campaignBudget|name|keyword\.(?:text|matchType)|negative|type)$/;
/** Text that people wrote. Everything else in capitals is a value of Google. */
const WRITTEN = /(?:name|text|url|urls|template|suffix|path1|path2|headlines?|descriptions?|domain)$/i;
const ABBREVIATIONS = /\b(cpc|cpa|cpm|cpv|roas|url|id|eu)(s?)\b/gi;

const id = z.string().regex(/^\d{1,20}$/), time = z.iso.datetime({ offset: true });
const input = z.object({
  account_id: z.string(),
  since: z.union([z.iso.date(), time]).optional().describe('First day in the time zone of the account, or a time with offset. Seven days ago when omitted. Google keeps 30 days'),
  until: z.union([z.iso.date(), time]).optional().describe('Last day, included, or a time with offset. Now when omitted'),
  campaign_id: id.optional().describe('This campaign with its ad groups, ads and keywords'),
  ad_group_id: id.optional().describe('This ad group with its ads and keywords'),
  kind: z.enum(Object.keys(KINDS) as [keyof typeof KINDS, ...Array<keyof typeof KINDS>]).optional().describe('targeting includes keywords'),
  limit: z.number().int().min(1).max(200).default(50),
  cursor: z.string().max(100).optional(),
}).refine(value => !(value.campaign_id && value.ad_group_id), 'Choose campaign_id or ad_group_id');
const change = z.object({
  time: z.string(), by: z.string(), with: z.string().optional(), change: z.string(), object: z.string(), id: z.string().optional(), name: z.string().optional(),
  campaign: z.string().optional(), ad_group: z.string().optional(), before: z.string().optional(), after: z.string().optional(),
});
type Change = z.infer<typeof change>;
const output = z.object({ changes: z.array(change), time_zone: z.string(), since: z.string(), until: z.string(), truncated: z.boolean(), next_cursor: z.string().optional() });

const FIELDS = ['change_date_time', 'change_resource_type', 'change_resource_name', 'client_type', 'user_email', 'old_resource', 'new_resource', 'resource_change_operation', 'changed_fields'].map(field => `change_event.${field}`).join(', ');
const CURSOR = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\|(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?)\|(\d{1,4})$/;
/** Google reads and returns times in the time zone of the account. */
const localTime = (at: number, timeZone: string) => new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'medium' }).format(at);

/**
 * change_event of the Google Ads API v25. Guide and fields read on 2026-12-23, and the filters, the 30-day limit and
 * the events of a live account checked the same day.
 */
export async function changeHistory(client: GoogleAdsRestClient, query: z.infer<typeof input>): Promise<z.infer<typeof output>> {
  const account = normalizeCustomerId(query.account_id), resumed = query.cursor === undefined ? undefined : CURSOR.exec(query.cursor);
  if (resumed === null) throw new AdportError('INVALID_INPUT', 'This cursor does not belong to google_change_history.');
  const customer = object((await client.search(account, 'SELECT customer.currency_code, customer.time_zone FROM customer', { maxRows: 1 }))[0]?.customer), timeZone = text(customer.timeZone);
  if (!timeZone) throw new AdportError('PROVIDER_ERROR', 'Google did not return the time zone of this account.');
  const now = Date.now(), present = localTime(now, timeZone), earliest = localTime(now - KEPT_DAYS * DAY_MS + 60_000, timeZone);
  const moment = (value: string, end: string) => value.length === 10 ? `${value} ${end}` : localTime(Date.parse(value), timeZone);
  let since = resumed?.[1] ?? (query.since ? moment(query.since, '00:00:00') : localTime(now - 7 * DAY_MS, timeZone));
  if (since.slice(0, 10) < earliest.slice(0, 10)) throw new AdportError('INVALID_INPUT', `Google keeps changes for ${KEPT_DAYS} days. The earliest day is ${earliest.slice(0, 10)}.`);
  if (since < earliest) since = earliest;
  const chosen = query.until ? moment(query.until, '23:59:59') : present, until = chosen < present ? chosen : present;
  if (since >= until) throw new AdportError('INVALID_INPUT', 'since must be before until, and in the past.');

  // Several changes can share one moment, so the cursor also counts how many of them were shown.
  const from = resumed?.[2] ?? `${until}.999999`, shownBefore = Number(resumed?.[3] ?? 0), wanted = shownBefore + query.limit + 1;
  const filters = [`change_event.change_date_time >= '${since}'`, `change_event.change_date_time <= '${from}'`,
    ...(query.campaign_id ? [`campaign.id = ${query.campaign_id}`] : []), ...(query.ad_group_id ? [`ad_group.id = ${query.ad_group_id}`] : []),
    ...(query.kind ? [`change_event.change_resource_type IN (${KINDS[query.kind].map(type => `'${type}'`).join(', ')})`] : [])];
  const found = (await client.search(account, `SELECT ${FIELDS}, campaign.name, ad_group.name FROM change_event WHERE ${filters.join(' AND ')} ORDER BY change_event.change_date_time DESC LIMIT ${wanted}`, { maxRows: wanted })).slice(shownBefore);
  const rows = found.slice(0, query.limit), last = text(object(rows.at(-1)?.changeEvent).changeDateTime);
  const names = await lookUp(client, account, rows.map(row => object(row.changeEvent)));
  const next = found.length > rows.length ? `${since}|${last}|${rows.filter(row => object(row.changeEvent).changeDateTime === last).length + (last === from ? shownBefore : 0)}` : undefined;
  return { changes: rows.map(row => shown(row, names, text(customer.currencyCode))), time_zone: timeZone, since: since.slice(0, 16), until: until.slice(0, 16), truncated: Boolean(next), ...(next ? { next_cursor: next } : {}) };
}

interface Name { object?: string; name: string }
const keywordName = (value: unknown): string | undefined => { const { text: words, matchType } = object(value); return words ? `${text(words)}${matchType ? ` (${readable(text(matchType)).toLowerCase()})` : ''}` : undefined; };
const keywordKind = (value: Row): string => value.negative === true ? 'negative keyword' : 'keyword';
/** An event holds the content of the changed object, but not under which key. */
const content = (value: unknown): Row => object(Object.values(object(value))[0]);

/** An update names neither the keyword nor the ad it is about. */
async function lookUp(client: GoogleAdsRestClient, account: string, events: Row[]): Promise<Map<string, Name>> {
  const names = new Map<string, Name>();
  // Google forgets removed keywords, but the event that added or removed one still names it.
  for (const event of events) for (const value of [content(event.oldResource), content(event.newResource)]) { const name = keywordName(value.keyword); if (name) names.set(text(event.changeResourceName), { name, object: keywordKind(value) }); }
  const unnamed = (type: string) => [...new Set(events.filter(event => event.changeResourceType === type).map(event => text(event.changeResourceName)))].filter(name => !names.has(name) && /^customers\/\d+\/\w+\/[\d~]+$/.test(name));
  const quoted = (values: string[]) => values.map(value => `'${value}'`).join(', '), ids = (values: string[]) => [...new Set(values.map(value => value.split(/[/~]/).at(-1)!))];
  const read = async (needed: string[], query: string, take: (row: Row) => void) => {
    // Names only help to read the list. Without them it still says what changed.
    if (needed.length) try { (await client.search(account, query, { maxRows: 1000 })).forEach(take); } catch { /* The ID stays. */ }
  };
  const groupCriteria = unnamed('AD_GROUP_CRITERION'), campaignCriteria = unnamed('CAMPAIGN_CRITERION'), ads = [...unnamed('AD'), ...unnamed('AD_GROUP_AD')];
  const criterion = (row: Row) => {
    const value = object(row.adGroupCriterion ?? row.campaignCriterion), name = keywordName(value.keyword) ?? text(value.displayName);
    if (name) names.set(text(value.resourceName), { name, ...(value.keyword ? { object: keywordKind(value) } : value.type ? { object: readable(text(value.type)).toLowerCase() } : {}) });
  };
  const constant = (row: Row) => {
    const value = object(row.geoTargetConstant ?? row.languageConstant), name = text(value.canonicalName) || text(value.name);
    for (const resource of campaignCriteria) if (name && resource.endsWith(`~${text(value.id)}`)) names.set(resource, { object: row.geoTargetConstant ? 'location' : 'language', name });
  };
  await Promise.all([
    read(groupCriteria, `SELECT ad_group_criterion.resource_name, ad_group_criterion.type, ad_group_criterion.negative, ad_group_criterion.display_name, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type FROM ad_group_criterion WHERE ad_group_criterion.resource_name IN (${quoted(groupCriteria)})`, criterion),
    read(ads, `SELECT ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.responsive_search_ad.headlines FROM ad_group_ad WHERE ad_group_ad.ad.id IN (${ids(ads).join(', ')})`, row => {
      const ad = object(object(row.adGroupAd).ad), headlines = object(ad.responsiveSearchAd).headlines, name = text(ad.name) || (Array.isArray(headlines) ? text(object(headlines[0]).text) : '');
      for (const resource of ads) if (name && ids([resource])[0] === text(ad.id)) names.set(resource, { name });
    }),
    // A location or language keeps its ID as the ID of the criterion, also after its removal.
    read(campaignCriteria, `SELECT campaign_criterion.resource_name, campaign_criterion.type, campaign_criterion.negative, campaign_criterion.display_name FROM campaign_criterion WHERE campaign_criterion.resource_name IN (${quoted(campaignCriteria)})`, criterion)
      .then(() => Promise.all([
        read(campaignCriteria, `SELECT geo_target_constant.id, geo_target_constant.canonical_name FROM geo_target_constant WHERE geo_target_constant.id IN (${ids(campaignCriteria).join(', ')})`, constant),
        read(campaignCriteria, `SELECT language_constant.id, language_constant.name FROM language_constant WHERE language_constant.id IN (${ids(campaignCriteria).join(', ')})`, constant),
      ])),
  ]);
  return names;
}

function shown(row: Row, names: Map<string, Name>, currency: string): Change {
  const event = object(row.changeEvent), before = content(event.oldResource), after = content(event.newResource), type = text(event.changeResourceType), resource = text(event.changeResourceName), operation = text(event.resourceChangeOperation);
  const whole = operation === 'REMOVE' ? before : after, known = names.get(resource), keyword = keywordName(whole.keyword);
  const kind = keyword ? keywordKind(whole) : known?.object ?? OBJECTS[type] ?? readable(type).toLowerCase();
  const campaign = text(object(row.campaign).name), group = text(object(row.adGroup).name), name = keyword ?? (text(whole.name) || known?.name || (type === 'CAMPAIGN' ? campaign : type === 'AD_GROUP' ? group : ''));
  const paths = text(event.changedFields).split(',').filter(path => path && (operation === 'UPDATE' ? path !== 'resourceName' : !IDENTITY.test(path)));
  const onlyStatus = operation === 'UPDATE' && paths.length === 1 && paths[0] === 'status' ? STATUS_VERBS[text(after.status)] : undefined;
  const labels = paths.map(label), verb = operation === 'CREATE' ? 'added' : operation === 'REMOVE' ? 'removed' : onlyStatus ?? `changed${labels.length && labels.length < 5 ? `: ${labels.map(value => /^[A-Z]{2}/.test(value) ? value : value.charAt(0).toLowerCase() + value.slice(1)).join(', ')}` : ''}`;
  const [old, current] = sides(paths, before, after, currency);
  return {
    time: text(event.changeDateTime).slice(0, 16), by: text(event.userEmail) || (AUTOMATIC.has(text(event.clientType)) ? 'Google' : 'Unknown'), ...(event.clientType ? { with: CLIENTS[text(event.clientType)] ?? readable(text(event.clientType)) } : {}),
    change: `${kind.charAt(0).toUpperCase()}${kind.slice(1)} ${verb}`, object: kind, ...(resource ? { id: resource.split(/[/~]/).at(-1) } : {}), ...(name ? { name } : {}),
    ...(campaign && type !== 'CAMPAIGN' ? { campaign } : {}), ...(group && type !== 'AD_GROUP' ? { ad_group: group } : {}), ...(old ? { before: old } : {}), ...(current ? { after: current } : {}),
  };
}

function sides(paths: string[], before: Row, after: Row, currency: string): [string, string] {
  const values = (source: Row) => paths.map(path => written(path, path.split('.').reduce<unknown>((value, key) => object(value)[key], source), currency));
  const old = values(before), current = values(after);
  // Headlines and descriptions come complete each time. Only what differs is of interest.
  old.forEach((list, index) => { const other = current[index]!; if (list.length > 1 || other.length > 1) { old[index] = list.filter(item => !other.includes(item)); current[index] = other.filter(item => !list.includes(item)); } });
  const join = (side: string[][]) => { const all = side.flatMap((list, index) => list.length ? [`${paths.length > 1 ? `${label(paths[index]!)}: ` : ''}${list.join(' / ')}`] : []).join('; '); return all.length > MAX_TEXT ? `${all.slice(0, MAX_TEXT)}…` : all; };
  return [join(old), join(current)];
}

function written(path: string, value: unknown, currency: string): string[] {
  if (Array.isArray(value)) return value.flatMap(item => { const row = object(item); return row.text ? [text(row.text)] : Object.keys(row).length ? [Object.entries(row).flatMap(([key, part]) => written(key, part, currency)).join(' ')] : written(path, item, currency); });
  if (typeof value === 'boolean') return [value ? 'Yes' : 'No'];
  const plain = text(value);
  if (!plain || /^customers\/\d+\//.test(plain)) return [];
  if (/micros$/i.test(path) && Number.isFinite(Number(plain))) return [`${(Number(plain) / 1e6).toFixed(2)} ${currency}`.trim()];
  if (/roas$/i.test(path) && Number.isFinite(Number(plain))) return [`${Number((Number(plain) * 100).toFixed(2))}%`];
  return [!WRITTEN.test(path) && /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(plain) ? readable(plain) : plain];
}

const readable = (value: string): string => { const words = value.replaceAll('_', ' ').toLowerCase().replace(ABBREVIATIONS, (_word, short: string, plural: string) => short.toUpperCase() + plural); return words.charAt(0).toUpperCase() + words.slice(1); };
/** networkSettings.targetSearchNetwork becomes "Target search network". */
const label = (path: string): string => readable(path.split('.').at(-1)!.replace(/Micros$/, '').replace(/([a-z0-9])([A-Z])/g, '$1_$2'));

export function googleHistoryTools(provider: GoogleAdsProvider): AnyToolDefinition[] {
  return [defineTool({ name: 'google_change_history', namespace: 'google', catalog: { category: 'reporting', exposure: 'standard' }, annotations: { readOnly: true }, input, output,
    description: 'Show who changed what in a Google Ads account, when and with which tool, including changes made outside Adport. Newest first, with the value before and after. Covers the last 30 days. Use it to explain a sudden change in results.',
    handler: query => provider.changeHistory(query) })];
}
