import { AdportError, entityName, type CopyInto, type CopyLevel, type CopySource, type CopyTarget } from '@adport/core';
import type { RedditAdsClient } from './client.js';
import type { RedditCreativeService } from './creatives.js';
import { redditId } from './schemas.js';

type Row = Record<string, unknown>;
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const record = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const isSet = (value: unknown) => value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && !value.length) && !(typeof value === 'object' && !Object.keys(value).length);
const pick = (row: Row, keys: readonly string[]): Row => Object.fromEntries(keys.filter(key => isSet(row[key])).map(key => [key, row[key]]));
const PATHS = { campaign: 'campaigns', ad_group: 'ad_groups', ad: 'ads' } as const;
const GONE = ['ARCHIVED', 'DELETED'], START_DELAY_MS = 5 * 60_000;

/**
 * Create and read schemas of Reddit's v3 docs (create/get campaign, ad group and ad) and its guides "Set Up a Standard Campaign" and
 * "Set Up a Max Campaign", read on 2026-12-26. Reddit calls Max campaigns AUTOMATED and takes other fields for them.
 */
const CAMPAIGN = ['objective', 'funding_instrument_id', 'spend_cap', 'app_id', 'invoice_label'] as const;
/** Reddit takes these only for a campaign that holds the budget. */
const CAMPAIGN_BUDGET = ['goal_type', 'goal_value', 'schedule', 'bid_value', 'bid_strategy', 'bid_type', 'optimization_goal', 'view_through_conversion_type', 'conversion_pixel_id'] as const;
const AD_GROUP = ['app_id', 'conversion_pixel_id', 'optimization_goal', 'view_through_conversion_type'] as const;
const STANDARD_AD_GROUP = [...AD_GROUP, 'optimization_strategy_type', 'product_set_id', 'saved_audience_id', 'shopping_targeting', 'shopping_type'] as const;
const AD_GROUP_BUDGET = ['bid_type', 'bid_strategy', 'bid_value', 'goal_type', 'goal_value', 'schedule'] as const;
const TARGETING = ['carriers', 'communities', 'custom_audience_ids', 'devices', 'excluded_communities', 'excluded_custom_audience_ids', 'excluded_geolocations', 'excluded_interests', 'excluded_keywords', 'expand_targeting', 'gender', 'geolocations', 'interests', 'keywords', 'locations', 'platforms', 'suppression_event_types', 'view_modes', 'languages'] as const;
const AD = ['post_id', 'profile_id', 'click_url_query_parameters', 'event_trackers', 'products', 'shopping_creative'] as const;
const MAX_AD = ['profile_id', 'asset_identifiers', 'thumbnail_asset_identifiers', 'destination', 'enhancements', 'event_trackers', 'supplementary_text', 'click_url_query_parameters'] as const;
/** Set by Reddit, given by the parent, or handled below. */
const KNOWN: Record<CopyLevel, readonly string[]> = {
  campaign: [...CAMPAIGN, ...CAMPAIGN_BUDGET, 'use_catalog', 'special_ad_categories', 'is_campaign_budget_optimization', 'is_max'],
  ad_group: [...STANDARD_AD_GROUP, ...AD_GROUP_BUDGET, 'targeting', 'campaign_id', 'campaign_objective_type', 'is_campaign_budget_optimization'],
  ad: [...AD, ...MAX_AD, 'click_url', 'ad_group_id', 'campaign_id', 'campaign_objective_type', 'preview_url', 'preview_expiry', 'rejection_reason', 'post_url', 'profile_username', 'materialization_status', 'error_reasons'],
};
const COMMON = ['id', 'name', 'type', 'ad_account_id', 'configured_status', 'effective_status', 'delivery_status', 'created_at', 'modified_at', 'start_time', 'end_time', 'skadnetwork_metadata'];

function money(row: Row): CopySource['budgets'] {
  const amount = (key: string) => { const value = row[key]; if (!isSet(value)) return 0; if (!Number.isSafeInteger(value) || Number(value) < 0) throw new AdportError('PROVIDER_ERROR', `reddit: ${key} is not an amount in micros`); return Number(value); };
  const goal = amount('goal_value'), cap = amount('spend_cap'), bid = amount('bid_value');
  return [
    ...(goal ? [{ kind: row.goal_type === 'LIFETIME_SPEND' ? 'total' as const : 'daily' as const, micros: goal }] : []),
    ...(cap ? [{ kind: 'total' as const, micros: cap }] : []), ...(bid ? [{ kind: 'bid' as const, micros: bid }] : []),
  ];
}

function source(level: CopyLevel, row: Row): CopySource {
  const type = String(row.type ?? ''), max = type === 'AUTOMATED' || row.is_max === true || type === 'DYNAMIC_CREATIVE_AD_TEMPLATE', budgetAbove = level === 'ad_group' && row.is_campaign_budget_optimization === true;
  const notices: string[] = [], targeting = record(row.targeting);
  let settings: Row;
  if (level === 'campaign') {
    const holdsBudget = max || row.is_campaign_budget_optimization === true;
    // The schema for standard campaigns marks the special category as read-only. Max campaigns take it.
    settings = { ...(max ? { type: 'AUTOMATED', ...pick(row, ['special_ad_categories']) } : { is_campaign_budget_optimization: holdsBudget, ...pick(row, ['use_catalog']) }), ...pick(row, CAMPAIGN), ...(holdsBudget ? pick(row, CAMPAIGN_BUDGET) : {}) };
    const special = Array.isArray(row.special_ad_categories) ? row.special_ad_categories.filter(value => value !== 'NONE') : [];
    if (special.length && !max) notices.push(`Reddit does not take the special ad category ${special.join(', ')} for a standard campaign through its API, and it cannot be added later. If the ads need it, create this campaign in Reddit Ads Manager instead.`);
  } else if (level === 'ad_group') {
    // Reddit places Max ads itself, so its guide has no locations for them.
    const copied = pick(targeting, max ? TARGETING.filter(key => key !== 'locations') : TARGETING);
    settings = max ? { type: 'AUTOMATED', targeting: copied, ...pick(row, AD_GROUP) } : {
      type: 'MANUAL', targeting: { ...copied, expand_targeting: targeting.expand_targeting === true }, ...pick(row, STANDARD_AD_GROUP),
      // Without a campaign budget Reddit wants the bid here. With one, null takes it from the campaign.
      ...(budgetAbove ? { bid_type: row.bid_type ?? null, bid_strategy: null, bid_value: null, goal_value: null, goal_type: null } : { bid_type: row.bid_type ?? null, bid_strategy: row.bid_strategy ?? null, ...pick(row, ['bid_value', 'goal_type', 'goal_value', 'schedule']) }),
    };
    if (isSet(row.skadnetwork_metadata)) notices.push('Reddit gives the copy a SKAdNetwork ID of its own. Each iOS app has a limited number of them.');
    const lost = Object.keys(targeting).filter(key => !(TARGETING as readonly string[]).includes(key) && isSet(targeting[key]));
    if (lost.length) notices.push(`Adport does not know this targeting and does not copy it: ${lost.join(', ')}.`);
  } else {
    if (max ? !isSet(row.asset_identifiers) : !isSet(row.post_id) && !isSet(row.shopping_creative)) invalid(`Reddit ad "${String(row.name ?? row.id)}" has no ${max ? 'assets' : 'post'} that a copy could use.`);
    // Reddit ignores click_url for product ads.
    settings = max ? { type, ...pick(row, MAX_AD) } : { type: 'UNSPECIFIED', ...pick(row, AD), ...(isSet(row.shopping_creative) ? {} : pick(row, ['click_url'])) };
    if (Date.parse(String(row.preview_expiry)) > Date.now()) notices.push('The preview link of an ad is not copied. Set a new one in Reddit Ads Manager.');
  }
  const unknown = Object.keys(row).filter(key => !COMMON.includes(key) && !KNOWN[level].includes(key) && isSet(row[key]) && row[key] !== false);
  if (unknown.length) notices.push(`Adport does not know these Reddit settings and does not copy them: ${unknown.join(', ')}.`);
  const parentId = level === 'ad_group' ? row.campaign_id : level === 'ad' ? row.ad_group_id : undefined, dated = level === 'ad_group' || level === 'campaign' && (max || row.is_campaign_budget_optimization === true);
  return {
    id: String(row.id), name: String(row.name ?? row.id), active: row.configured_status === 'ACTIVE', settings, ...(parentId === undefined ? {} : { parentId: String(parentId) }),
    ...(level === 'ad' || budgetAbove || (max && level === 'ad_group') ? {} : { budgets: money(row) }),
    ...(dated ? { schedule: { ...(typeof row.start_time === 'string' ? { start: row.start_time } : {}), end: typeof row.end_time === 'string' ? row.end_time : null } } : {}),
    ...(notices.length ? { notices } : {}),
  };
}

export function redditCopies(client: RedditAdsClient, creatives: RedditCreativeService): (accountId: string) => CopyTarget {
  return accountId => {
    /** An ad group must not start before a campaign that starts later. */
    const starts = new Map<string, string>();
    const remember = (row: Row) => { if (typeof row.start_time === 'string') starts.set(String(row.id), row.start_time); else starts.delete(String(row.id)); };
    const children = async (level: 'campaign' | 'ad_group', parentId: string, limit: number) => {
      const below = level === 'campaign' ? 'ad_group' as const : 'ad' as const, key = level === 'campaign' ? 'campaign_id' : 'ad_group_id';
      const rows = await client.getPaged<Row>(`ad_accounts/${accountId}/${PATHS[below]}`, { [key]: parentId, 'page.size': 1000 }, 5000);
      if (rows.some(row => !redditId.safeParse(row?.id).success || row[key] !== parentId || row.ad_account_id !== undefined && row.ad_account_id !== accountId)) throw new AdportError('PROVIDER_ERROR', 'reddit: list returned another account or parent');
      return rows.filter(row => !GONE.includes(String(row.configured_status))).slice(0, limit).map(row => ({ level: below, source: source(below, row) }));
    };
    return {
      platform: 'Reddit', labels: { campaign: 'campaign', ad_group: 'ad group', ad: 'ad' },
      async read(level, id) {
        if (!redditId.safeParse(id).success) invalid(`This is not a Reddit ${level.replace('_', ' ')} ID.`);
        const row = await creatives.owned(accountId, PATHS[level], id);
        if (GONE.includes(String(row.configured_status))) invalid(`Reddit ${level.replace('_', ' ')} "${String(row.name ?? id)}" is ${String(row.configured_status).toLowerCase()} and cannot be copied or used for a copy.`);
        if (level === 'campaign') remember(row);
        return source(level, row);
      },
      children: (level, from, limit) => children(level, from.id, limit),
      async fits(level, from, parent) {
        const max = parent.settings.type === 'AUTOMATED';
        if ((level === 'ad' ? from.settings.type === 'DYNAMIC_CREATIVE_AD_TEMPLATE' : from.settings.type === 'AUTOMATED') !== max) invalid('Reddit Max campaigns and standard campaigns take different ad groups and ads. Choose a place of the same kind.');
        if (max && (await children(level === 'ad' ? 'ad_group' : 'campaign', parent.id, 1)).length) invalid(level === 'ad' ? 'A Reddit Max ad group has only one ad. Copy the whole campaign instead.' : 'A Reddit Max campaign has only one ad group. Copy the whole campaign instead.');
        if (from.parentId === parent.id) return;
        if (level === 'ad') {
          if (Boolean(from.settings.shopping_creative) !== Boolean(parent.settings.shopping_type)) invalid('Product ads need an ad group with products, and other ads one without.');
          return;
        }
        const own = await creatives.owned(accountId, 'campaigns', from.parentId!);
        if ((own.is_campaign_budget_optimization === true) !== (max || parent.settings.is_campaign_budget_optimization === true)) invalid('One of the two Reddit campaigns holds the budget itself and the other leaves it to its ad groups. Choose a campaign of the same kind.');
        if (own.objective !== parent.settings.objective) invalid(`Reddit campaign "${parent.name}" has the objective ${String(parent.settings.objective)}, and this ad group was made for ${String(own.objective)}.`);
      },
      check(level, from, into) {
        const label = level.replace('_', ' ');
        if (!entityName(500, 3).safeParse(into.name).success) invalid(`Reddit needs a name of 3 to 500 characters on one line. This ${label} name does not fit: "${into.name}".`);
        if (from.settings.goal_type === 'LIFETIME_SPEND' && !into.end) invalid(`Reddit ${label} "${from.name}" has a lifetime budget and needs an end. Pass end_time.`);
        if (into.end && !into.start && Date.parse(into.end) <= Date.now() + START_DELAY_MS) invalid(`Reddit ${label} "${from.name}" would end before it can start. Pass a later end_time.`);
      },
      async create(level, from, into: CopyInto) {
        const data: Row = { ...from.settings, name: into.name, configured_status: into.active ? 'ACTIVE' : 'PAUSED' };
        if (level !== 'campaign') data[level === 'ad_group' ? 'campaign_id' : 'ad_group_id'] = into.parentId;
        if (from.schedule) {
          const soon = Date.now() + START_DELAY_MS, above = level === 'ad_group' ? Date.parse(starts.get(into.parentId!) ?? '') : NaN;
          data.start_time = new Date(Math.max(into.start === undefined ? soon : Date.parse(into.start), Number.isNaN(above) ? 0 : above)).toISOString();
          data.end_time = into.end ?? null;
        }
        const row = record((await client.post<unknown>(`ad_accounts/${accountId}/${PATHS[level]}`, { data })).data), id = redditId.safeParse(row.id);
        if (!id.success || row.ad_account_id !== accountId || row.configured_status !== data.configured_status) throw new AdportError('PROVIDER_ERROR', `Reddit did not confirm the new ${level.replace('_', ' ')}${id.success ? ` ${id.data}` : ''}. Check it in Reddit Ads Manager before you try again.`, { resource_ids: id.success ? [id.data] : [] });
        if (level === 'campaign') remember({ ...data, id: id.data });
        return id.data;
      },
    };
  };
}
