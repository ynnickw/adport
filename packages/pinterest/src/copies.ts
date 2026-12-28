import { AdportError, entityName, type CopyInto, type CopyLevel, type CopySource, type CopyTarget } from '@adport/core';
import { z } from 'zod';
import type { PinterestAdsClient } from './client.js';
import type { PinterestCreativeService } from './creatives.js';
import { pinterestId } from './schemas.js';

type Row = Record<string, unknown>;
type Budgets = NonNullable<CopySource['budgets']>;
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const record = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const isSet = (value: unknown) => value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && !value.length) && !(typeof value === 'object' && !Object.keys(value).length);
/** Pinterest returns unset fields as null, also inside objects, but does not take null for all of them. */
const pruned = (value: unknown): unknown => Array.isArray(value) ? value.map(pruned) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, pruned(item)] as const).filter(([, item]) => isSet(item))) : value;
const pick = (row: Row, keys: readonly string[]): Row => Object.fromEntries(keys.map(key => [key, pruned(row[key])] as const).filter(([, value]) => isSet(value)));
const PATHS = { campaign: 'campaigns', ad_group: 'ad_groups', ad: 'ads' } as const, LABELS = { campaign: 'campaign', ad_group: 'ad group', ad: 'ad' } as const;

/** Create and read schemas of Pinterest's OpenAPI 5.32.0 (github.com/pinterest/api-description, v5), read on 2026-12-26. */
const CAMPAIGN = ['objective_type', 'is_campaign_budget_optimization', 'is_flexible_daily_budgets', 'is_automated_campaign', 'is_performance_plus', 'is_top_of_search', 'is_ltv_optimized', 'intended_promotion_type', 'order_line_id', 'tracking_urls', 'bid_options', 'app_id', 'app_platform', 'app_skan_version'] as const;
const OBJECTIVES = ['AWARENESS', 'CONSIDERATION', 'WEB_CONVERSION', 'CATALOG_SALES', 'VIDEO_COMPLETION', 'APP_INSTALL', 'SALES', 'LEADS', 'CTV_CONSIDERATION'];
const AD_GROUP = ['billable_event', 'bid_strategy_type', 'optimization_goal_metadata', 'lifetime_frequency_cap', 'enable_offsite_placement', 'is_creative_optimization', 'promotion_application_level', 'feed_profile_id', 'use_performance_plus_dynamic_retargeting', 'performance_plus_value_strategies', 'placement_traffic_type', 'ext_features', 'is_local_inventory', 'overlay_ids', 'overlay_application_level', 'overlay_smart_adjust_settings', 'pacing_delivery_type', 'bid_multiplier'] as const;
/** A targeting template replaces these. */
const AD_GROUP_TARGETING = ['tracking_urls', 'auto_targeting_enabled', 'placement_group'] as const;
const TARGETING = ['AGE_BUCKET', 'APPTYPE', 'AUDIENCE_EXCLUDE', 'AUDIENCE_INCLUDE', 'GENDER', 'GEO', 'GEO_EXCLUDE', 'INTEREST', 'LOCALE', 'LOCATION', 'LOCATION_EXCLUDE', 'MAXIMUM_AGE', 'MINIMUM_AGE', 'SHOPPING_RETARGETING', 'TARGETING_STRATEGY'] as const;
const AD = ['pin_id', 'creative_type', 'android_deep_link', 'carousel_android_deep_links', 'carousel_destination_urls', 'carousel_ios_deep_links', 'click_tracking_url', 'customizable_cta_type', 'is_dynamic_cta', 'cta_types', 'destination_url', 'disclosure_type', 'disclosure_url', 'collections_header_type', 'ios_deep_link', 'is_collage_single_destination', 'is_collage_accepted_terms', 'is_removable', 'lead_form_id', 'quiz_pin_data', 'tracking_urls', 'view_tracking_url', 'collection_items_destination_url_template'] as const;
const PRODUCT_GROUP = ['catalog_product_group_id', 'catalog_product_group_name', 'bid_in_micro_currency', 'included', 'slideshow_collections_title', 'slideshow_collections_description', 'is_mdl', 'status', 'tracking_url', 'creative_type', 'collections_hero_pin_id', 'collections_hero_destination_url', 'is_generate_background', 'is_image_auto_resizing', 'is_dynamic_titles', 'customizable_cta_type', 'is_dynamic_cta', 'cta_types', 'collections_header_type', 'selected_image_tag', 'selected_video_tag', 'preferred_media_type', 'dynamic_titles_approval_type', 'generated_background_styles'] as const;
/** Set by Pinterest, given by the parent, or handled below. */
const KNOWN: Record<CopyLevel, readonly string[]> = {
  campaign: [...CAMPAIGN, 'daily_spend_cap', 'lifetime_spend_cap', 'default_ad_group_budget_in_micro_currency', 'is_carting', 'performance_plus_campaign_settings'],
  ad_group: [...AD_GROUP, ...AD_GROUP_TARGETING, 'campaign_objective_type', 'targeting_spec', 'targeting_template_ids', 'customer_segment_id', 'promotion_id', 'promotion_ids', 'budget_in_micro_currency', 'budget_type', 'bid_in_micro_currency', 'local_ad_radius_in_miles', 'local_inventory_radius_in_miles', 'campaign_id', 'conversion_learning_mode_type', 'dca_assets', 'base_ad_group_id', 'performance_plus_campaign_settings'],
  ad: [...AD, 'ad_group_id', 'campaign_id', 'grid_click_type', 'is_carting', 'is_pin_deleted', 'carting_platform_type', 'carting_products', 'rejected_reasons', 'rejection_labels', 'review_status', 'base_ad_id'],
};
const COMMON = ['id', 'ad_account_id', 'name', 'status', 'start_time', 'end_time', 'created_time', 'updated_time', 'type', 'summary_status'];
const GONE = ['ARCHIVED', 'DELETED_DRAFT'], KEYWORDS_PER_REQUEST = 100, PRODUCT_GROUPS_PER_REQUEST = 30;

const micros = (value: unknown, key: string) => { const amount = isSet(value) ? Number(value) : 0; if (!Number.isSafeInteger(amount) || amount < 0) throw new AdportError('PROVIDER_ERROR', `pinterest: ${key} is not an amount in micros`); return amount; };
const money = (kind: Budgets[number]['kind'], amount: number): Budgets => amount ? [{ kind, micros: amount }] : [];
/** Pinterest counts in Unix seconds, and 0 or -1 stands for none. */
const iso = (seconds: unknown) => typeof seconds === 'number' && seconds > 0 ? new Date(seconds * 1000).toISOString() : undefined;
const seconds = (time: string) => Math.floor(Date.parse(time) / 1000);
const chosen = (value: unknown) => isSet(value) && String(value) !== '0';
const reasons = (value: unknown) => list(value).flatMap(item => typeof item === 'string' ? [item] : [record(item).message, ...list(record(item).error_messages)]).filter(text => typeof text === 'string' && text).join(' ').slice(0, 500);
const chunks = <T>(items: T[], size: number) => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

export function pinterestCopies(client: PinterestAdsClient, creatives: PinterestCreativeService): (accountId: string) => CopyTarget {
  return accountId => {
    const base = `ad_accounts/${accountId}`, campaigns = new Map<string, Promise<Row>>();
    const campaign = (id: string) => { if (!campaigns.has(id)) campaigns.set(id, creatives.getEntity(accountId, 'campaigns', id)); return campaigns.get(id)!; };
    const all = async (path: string, filter: Record<string, string>): Promise<Row[]> => {
      const rows: Row[] = [], seen = new Set<string>();
      for (let bookmark: string | null | undefined; ;) {
        const page = await client.get(`${base}/${path}`, z.object({ items: z.array(z.record(z.string(), z.unknown())), bookmark: z.string().nullish() }), new URLSearchParams({ ...filter, page_size: '250', ...(bookmark ? { bookmark } : {}) }));
        rows.push(...page.items); bookmark = page.bookmark;
        if (!bookmark) return rows;
        if (seen.has(bookmark) || rows.length > 10_000) throw new AdportError('PROVIDER_ERROR', `pinterest: the list of ${path} did not end`);
        seen.add(bookmark);
      }
    };
    /** Keywords hang on a campaign or an ad group and are no level of their own. */
    const keywords = async (parent: 'campaign_id' | 'ad_group_id', id: string) => {
      const rows = await all('keywords', { [parent]: id });
      if (rows.some(row => row.parent_id !== id || typeof row.value !== 'string')) throw new AdportError('PROVIDER_ERROR', 'pinterest: keyword list returned another parent');
      const live = rows.filter(row => row.archived !== true);
      if (live.some(row => !isSet(row.match_type))) throw new AdportError('PROVIDER_ERROR', 'pinterest: a keyword has no match type');
      return live.map(row => ({ match_type: row.match_type, value: row.value }));
    };

    const source = async (level: CopyLevel, row: Row): Promise<CopySource> => {
      const id = String(row.id), name = String(row.name ?? id), notices: string[] = [], start = iso(row.start_time), end = iso(row.end_time) ?? null;
      let settings: Row, budgets: Budgets = [], parentId: string | undefined, dated = true;
      if (level === 'campaign') {
        if (!OBJECTIVES.includes(String(row.objective_type))) invalid(`Pinterest no longer creates campaigns with the objective ${String(row.objective_type)}.`);
        const daily = micros(row.daily_spend_cap, 'daily_spend_cap'), total = micros(row.lifetime_spend_cap, 'lifetime_spend_cap'), words = await keywords('campaign_id', id);
        settings = { ...pick(row, CAMPAIGN), ...(daily ? { daily_spend_cap: daily } : {}), ...(total ? { lifetime_spend_cap: total } : {}), ...(words.length ? { keywords: words } : {}) };
        budgets = [...money('daily', daily), ...money('total', total)];
        if (['WEB_CONVERSION', 'CATALOG_SALES'].includes(String(row.objective_type))) notices.push(`Pinterest replaces the objective ${String(row.objective_type)} with SALES and LEADS. It accepts new campaigns with the old one until 1 February 2027.`);
      } else if (level === 'ad_group') {
        parentId = String(row.campaign_id);
        const above = await campaign(parentId), shared = above.is_campaign_budget_optimization === true, template = list(row.targeting_template_ids).filter(chosen), targeting = { ...record(row.targeting_spec) }, radius = row.local_ad_radius_in_miles ?? row.local_inventory_radius_in_miles;
        // Pinterest refuses these combinations.
        if (chosen(row.customer_segment_id)) delete targeting.AUDIENCE_INCLUDE;
        if (isSet(targeting.MINIMUM_AGE)) delete targeting.AGE_BUCKET;
        const words = await keywords('ad_group_id', id), groups = (await all('product_group_promotions', { ad_group_id: id, entity_statuses: 'ACTIVE,PAUSED' })).filter(group => !GONE.includes(String(group.status)));
        if (groups.some(group => group.ad_group_id !== undefined && group.ad_group_id !== id)) throw new AdportError('PROVIDER_ERROR', 'pinterest: product group list returned another ad group');
        if (groups.some(group => !isSet(group.catalog_product_group_id))) invalid(`Pinterest ad group "${name}" has product groups of the old kind, without a catalog product group. Pinterest does not create those any more.`);
        const budget = shared ? 0 : micros(row.budget_in_micro_currency, 'budget_in_micro_currency'), bid = row.bid_strategy_type === 'AUTOMATIC_BID' ? 0 : micros(row.bid_in_micro_currency, 'bid_in_micro_currency'), goals = record(row.optimization_goal_metadata);
        settings = {
          // Zero stands for no frequency cap and no bid multiplier, and Pinterest returns -1 for no frequency cap.
          ...Object.fromEntries(Object.entries(pick(row, AD_GROUP)).filter(([key, value]) => value !== 0 && !(key === 'lifetime_frequency_cap' && Number(value) < 0))), ...(template.length ? { targeting_template_ids: template } : { ...pick(row, AD_GROUP_TARGETING), targeting_spec: pick(targeting, TARGETING) }),
          ...(chosen(row.customer_segment_id) ? { customer_segment_id: row.customer_segment_id } : {}), ...(isSet(row.promotion_ids) ? { promotion_ids: row.promotion_ids } : chosen(row.promotion_id) ? { promotion_id: row.promotion_id } : {}), ...(isSet(radius) ? { local_ad_radius_in_miles: radius } : {}),
          ...(budget ? { budget_in_micro_currency: budget, budget_type: row.budget_type === 'LIFETIME' ? 'LIFETIME' : 'DAILY' } : {}), ...(bid ? { bid_in_micro_currency: bid } : {}),
          ...(words.length ? { keywords: words } : {}), ...(groups.length ? { product_groups: groups.map(group => pick(group, PRODUCT_GROUP)) } : {}),
        };
        budgets = [
          ...money(row.budget_type === 'LIFETIME' ? 'total' : 'daily', budget), ...money('bid', bid), ...money('bid', micros(record(goals.conversion_tag_v3_goal_metadata).cpa_goal_value_in_micro_currency, 'the CPA goal')), ...money('bid', micros(record(goals.scrollup_goal_metadata).scrollup_goal_value_in_micro_currency, 'the scroll-up goal')),
          ...groups.flatMap(group => money('bid', micros(group.bid_in_micro_currency, 'the bid of a product group'))),
        ];
        // With a campaign budget Pinterest follows the dates of the campaign, and most accounts cannot set others.
        dated = !shared || end !== null || 'lifetime_frequency_cap' in settings || Boolean(start && Date.parse(start) > Date.now());
        const lost = Object.keys(targeting).filter(key => !(TARGETING as readonly string[]).includes(key) && isSet(targeting[key]));
        if (lost.length) notices.push(`Adport does not know this targeting and does not copy it: ${lost.join(', ')}.`);
        if (isSet(pruned(row.dca_assets))) notices.push(`Pinterest does not take dynamic creative assets through its API. The copy of "${name}" has none.`);
      } else {
        parentId = String(row.ad_group_id); dated = false;
        settings = pick(row, AD);
        // The API documentation names COLLECTION as the new name of this type.
        if (settings.creative_type === 'SHOP_THE_PIN') settings.creative_type = 'COLLECTION';
        if (row.is_carting === true || isSet(row.carting_products)) notices.push(`Pinterest does not take the shops of a where-to-buy ad through its API. The copy of "${name}" is a normal ad.`);
        if (row.is_pin_deleted === true) notices.push(`The Pin of ad "${name}" was deleted, so Pinterest can refuse the copy.`);
      }
      if (list(record(row.performance_plus_campaign_settings).pinner_list_exclusions).length) notices.push(`Pinterest has ended audience exclusions in Performance+ settings. The copy of "${name}" has none.`);
      const unknown = Object.keys(row).filter(key => !COMMON.includes(key) && !KNOWN[level].includes(key) && isSet(pruned(row[key])) && row[key] !== false);
      if (unknown.length) notices.push(`Adport does not know these Pinterest settings and does not copy them: ${unknown.join(', ')}.`);
      return { id, name, active: row.status === 'ACTIVE', settings, ...(parentId ? { parentId } : {}), ...(budgets.length ? { budgets } : {}), ...(dated ? { schedule: { ...(start ? { start } : {}), end } } : {}), ...(notices.length ? { notices } : {}) };
    };

    /** Creates what hangs on a new campaign or ad group. */
    const attach = async (level: CopyLevel, id: string, words: unknown[], groups: unknown[]) => {
      const missing = (what: string, done: number, of: number, error: unknown): never => { throw new AdportError('PROVIDER_ERROR', `Pinterest created ${LABELS[level]} ${id}, but only ${done} of ${of} ${what}. Add the rest there or archive it.${error instanceof AdportError ? ` ${error.message}` : ''}`, { resource_ids: [id] }); };
      let done = 0;
      for (const part of chunks(words, KEYWORDS_PER_REQUEST)) {
        try {
          const answer = await client.mutate(`${base}/keywords`, 'POST', { parent_id: id, keywords: part }, z.object({ keywords: z.array(z.unknown()), errors: z.array(z.unknown()).nullish() }));
          done += answer.keywords.length;
          if (isSet(answer.errors) || answer.keywords.length !== part.length) throw new AdportError('PROVIDER_ERROR', reasons(answer.errors));
        } catch (error) { missing('keywords', done, words.length, error); }
      }
      done = 0;
      for (const part of chunks(groups, PRODUCT_GROUPS_PER_REQUEST)) {
        try {
          const answer = await client.mutate(`${base}/product_group_promotions`, 'POST', { ad_group_id: id, product_group_promotion: part }, z.object({ items: z.array(z.looseObject({ data: z.unknown().optional(), exceptions: z.unknown().optional() })) })), good = answer.items.filter(item => isSet(record(item.data).id) && !isSet(item.exceptions));
          done += good.length;
          if (good.length !== part.length) throw new AdportError('PROVIDER_ERROR', reasons(answer.items.flatMap(item => item.exceptions ?? [])));
        } catch (error) { missing('product groups', done, groups.length, error); }
      }
    };

    return {
      platform: 'Pinterest', labels: LABELS,
      async read(level, id) {
        if (!pinterestId.safeParse(id).success) invalid(`This is not a Pinterest ${LABELS[level]} ID.`);
        // A plan is made again before it is applied, and must then see what is there now.
        campaigns.clear();
        const row = level === 'campaign' ? await campaign(id) : await creatives.getEntity(accountId, PATHS[level], id), name = String(row.name ?? id);
        if (GONE.includes(String(row.status))) invalid(`Pinterest ${LABELS[level]} "${name}" is ${row.status === 'ARCHIVED' ? 'archived' : 'deleted'} and cannot be copied or used for a copy.`);
        const made = row[level === 'ad' ? 'base_ad_id' : 'base_ad_group_id'];
        if (chosen(made) && made !== id) invalid(`Pinterest made ${LABELS[level]} "${name}" itself from ${String(made)} for Performance+. Copy that one instead.`);
        if (level === 'ad' && !isSet(row.pin_id)) invalid(`Pinterest ad "${name}" has no Pin that a copy could use.`);
        return source(level, row);
      },
      async children(level, from, limit) {
        const below = level === 'campaign' ? 'ad_group' as const : 'ad' as const, key = level === 'campaign' ? 'campaign_id' : 'ad_group_id';
        const rows = (await all(PATHS[below], { [`${key}s`]: from.id, entity_statuses: 'ACTIVE,PAUSED,DRAFT' })).filter(row => !GONE.includes(String(row.status)));
        if (rows.some(row => !pinterestId.safeParse(row.id).success || row[key] !== from.id || row.ad_account_id !== undefined && row.ad_account_id !== accountId)) throw new AdportError('PROVIDER_ERROR', 'pinterest: list returned another account or parent');
        const made = (row: Row) => { const origin = row[below === 'ad' ? 'base_ad_id' : 'base_ad_group_id']; return chosen(origin) && origin !== row.id ? String(origin) : undefined; };
        const items: Array<{ level: 'ad_group' | 'ad'; source: CopySource }> = [];
        for (const row of rows.filter(row => !made(row)).slice(0, limit)) {
          const item = await source(below, row);
          if (rows.some(other => made(other) === row.id)) item.notices = [...item.notices ?? [], `Pinterest makes further ${LABELS[below]}s from "${item.name}" itself for Performance+. Those are not copied.`];
          items.push({ level: below, source: item });
        }
        return items;
      },
      async fits(level, from, parent) {
        if (level === 'ad' || from.parentId === parent.id) return;
        const own = await campaign(from.parentId!), other = parent.settings;
        if ((own.is_campaign_budget_optimization === true) !== (other.is_campaign_budget_optimization === true)) invalid('One of the two Pinterest campaigns holds the budget itself and the other leaves it to its ad groups. Choose a campaign of the same kind.');
        if (own.objective_type !== other.objective_type) invalid(`Pinterest campaign "${parent.name}" has the objective ${String(other.objective_type)}, and this ad group was made for ${String(own.objective_type)}.`);
        if ((own.is_performance_plus === true) !== (other.is_performance_plus === true)) invalid('One of the two Pinterest campaigns uses Performance+ and the other does not. Choose a campaign of the same kind.');
        if (isSet(own.intended_promotion_type) && isSet(other.intended_promotion_type) && own.intended_promotion_type !== other.intended_promotion_type) invalid('One of the two Pinterest campaigns promotes Pins and the other a catalog. Choose a campaign of the same kind.');
      },
      check(level, from, into) {
        if (!entityName(255).safeParse(into.name).success) invalid(`Pinterest needs a name of up to 255 characters on one line. This ${LABELS[level]} name does not fit: "${into.name}".`);
        if (into.end) return;
        if (from.settings.budget_type === 'LIFETIME' || from.settings.is_campaign_budget_optimization === true && from.settings.lifetime_spend_cap) invalid(`Pinterest ${LABELS[level]} "${from.name}" has a lifetime budget and needs an end. Pass end_time.`);
        if (from.settings.lifetime_frequency_cap) invalid(`Pinterest ad group "${from.name}" limits how often people see its ads and needs an end. Pass end_time.`);
      },
      async create(level, from, into: CopyInto) {
        const { keywords: words, product_groups: groups, ...settings } = from.settings, body: Row = { ...settings, name: into.name, status: into.active ? 'ACTIVE' : 'PAUSED' };
        const parentKey = level === 'ad_group' ? 'campaign_id' : level === 'ad' ? 'ad_group_id' : undefined;
        if (parentKey) body[parentKey] = into.parentId;
        // Without a start, Pinterest begins with the campaign, and the campaign now.
        if (from.schedule && into.start) body.start_time = seconds(into.start);
        if (from.schedule && into.end) body.end_time = seconds(into.end);
        const { items } = await client.mutate(`${base}/${PATHS[level]}`, 'POST', [body], z.object({ items: z.array(z.looseObject({ data: z.unknown().optional(), exceptions: z.unknown().optional() })) }));
        const row = record(items[0]?.data), id = pinterestId.safeParse(row.id), refused = reasons([items[0]?.exceptions ?? []].flat());
        if (items.length !== 1 || !id.success || isSet(items[0]?.exceptions)) throw new AdportError('PROVIDER_ERROR', `Pinterest did not create the ${LABELS[level]}.${refused ? ` ${refused}` : ''}`, { resource_ids: id.success ? [id.data] : [] });
        if (row.ad_account_id !== undefined && row.ad_account_id !== accountId || row.status !== body.status || parentKey && row[parentKey] !== into.parentId) throw new AdportError('PROVIDER_ERROR', `Pinterest did not confirm the new ${LABELS[level]} ${id.data}. Check it in Pinterest Ads Manager before you try again.`, { resource_ids: [id.data] });
        await attach(level, id.data, list(words), list(groups));
        return id.data;
      },
    };
  };
}
