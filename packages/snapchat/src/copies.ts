import { AdportError, entityName, type CopyInto, type CopyLevel, type CopySource, type CopyTarget } from '@adport/core';
import { z } from 'zod';
import type { SnapchatAdsClient } from './client.js';
import type { SnapchatCreativeService } from './creatives.js';
import { snapchatId } from './schemas.js';

type Row = Record<string, unknown>;
const rowSchema = z.looseObject({ id: snapchatId });
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', message); };
const record = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const isSet = (value: unknown) => value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && !value.length) && !(typeof value === 'object' && !Object.keys(value).length);
const pick = (row: Row, keys: readonly string[]): Row => Object.fromEntries(keys.filter(key => isSet(row[key])).map(key => [key, row[key]]));
const PLURAL = { campaign: 'campaigns', ad_group: 'adsquads', ad: 'ads' } as const, SINGULAR = { campaign: 'campaign', ad_group: 'adsquad', ad: 'ad' } as const;
const LABELS = { campaign: 'campaign', ad_group: 'ad squad', ad: 'ad' } as const, START_DELAY_MS = 5 * 60_000;

/**
 * Attribute tables of Snap's pages Campaigns, Ad Squads, Ads, Ad Squad Ui Render Data, Targeting and Dynamic Product Ads
 * (https://developers.snap.com/api/marketing-api/Ads-API), read on 2026-12-26.
 */
const CAMPAIGN = ['objective', 'objective_v2_properties', 'measurement_spec', 'regulations', 'mobile_app_properties', 'pacing_level', 'shared_properties', 'product_properties', 'daily_budget_micro', 'lifetime_spend_cap_micro'] as const;
const AD_SQUAD = ['type', 'child_ad_type', 'billing_event', 'optimization_goal', 'bid_strategy', 'placement_v2', 'brand_safety_config', 'included_content_types', 'excluded_content_types', 'forced_view_setting', 'conversion_window', 'story_ad_creative_type', 'cap_and_exclusion_config', 'ad_scheduling_config', 'pixel_id', 'measurement_provider_names', 'pacing_type', 'event_sources', 'campaign_budget_optimization_properties'] as const;
/** With Smart Budgets Snap sets these from the campaign. */
const AD_SQUAD_BUDGET = ['daily_budget_micro', 'lifetime_budget_micro', 'delivery_constraint'] as const;
/** Set by Snap, given by the parent, or handled below. */
const KNOWN: Record<CopyLevel, readonly string[]> = {
  campaign: [...CAMPAIGN, 'ad_account_id', 'buy_model', 'reserved_type', 'auto_bid_max_bid_micro', 'pacing_properties_version', 'is_auto_generated', 'sbo_tcpa_eligibility'],
  ad_group: [...AD_SQUAD, ...AD_SQUAD_BUDGET, 'bid_micro', 'targeting', 'product_properties', 'skadnetwork_properties', 'campaign_id', 'auto_bid', 'target_bid', 'roas_value_micro', 'placement', 'targeting_reach_status', 'ad_squad_ad_restrictions', 'delivery_properties_version', 'reach_goal', 'impression_goal', 'reach_and_frequency_status'],
  ad: ['creative_id', 'type', 'render_type', 'third_party_on_swipe_tracking_urls', 'third_party_paid_impression_tracking_urls', 'ad_squad_id', 'review_status', 'review_status_reasons', 'review_status_details', 'paying_advertiser_name', 'approval_type'],
};
const COMMON = ['id', 'name', 'status', 'created_at', 'updated_at', 'start_time', 'end_time', 'deleted', 'effective_status', 'delivery_status', 'creation_state', 'created_by_app_id', 'created_by_user'];

const micros = (row: Row, key: string) => { const value = isSet(row[key]) ? Number(row[key]) : 0; if (!Number.isSafeInteger(value) || value < 0) throw new AdportError('PROVIDER_ERROR', `snapchat: ${key} is not an amount in micros`); return value; };
const budget = (row: Row, key: string, kind: 'daily' | 'total' | 'bid') => { const value = micros(row, key); return value ? [{ kind, micros: value }] : []; };
/** Snap takes tracking URLs as text and returns them as objects. */
const urls = (value: unknown) => Array.isArray(value) ? value.map(item => typeof item === 'string' ? item : String(record(item).tracking_url ?? '')).filter(Boolean) : [];
const smart = (campaign: Row) => campaign.pacing_level === 'CAMPAIGN', lifetime = (campaign: Row) => smart(campaign) && micros(campaign, 'lifetime_spend_cap_micro') > 0;
const equal = (left: unknown, right: unknown): boolean => JSON.stringify(sorted(left ?? null)) === JSON.stringify(sorted(right ?? null));
const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, sorted(item)])) : value;

export function snapchatCopies(client: SnapchatAdsClient, creatives: SnapchatCreativeService): (accountId: string) => CopyTarget {
  return accountId => {
    const rows = new Map<string, Promise<Row>>(), get = (level: CopyLevel, id: string) => {
      const key = `${level} ${id}`;
      if (!rows.has(key)) rows.set(key, creatives.owned(accountId, PLURAL[level], id));
      return rows.get(key)!;
    };
    /** Where conversions happen, which Ads Manager keeps apart from the ad squad. One list covers the account. */
    let locations: Promise<Map<string, string>> | undefined;
    /** Ad squads that share a lifetime budget of their campaign. */
    const sharingLifetime = new Set<string>();
    const conversionLocation = async (id: string) => (await (locations ??= client.collection(`adaccounts/${accountId}/ad_squad_ui_render_data`, 'ad_squad_ui_render_data', 'ad_squad_ui_render_data', z.looseObject({ ad_squad_id: z.string().optional(), conversion_location: z.string().nullish() }), { limit: '1000' })
      .then(items => new Map(items.flatMap(item => item.ad_squad_id && item.conversion_location ? [[item.ad_squad_id, item.conversion_location] as const] : []))))).get(id);

    const targetingOf = async (row: Row): Promise<Row> => {
      const { separated_types: separated, ...targeting } = record(row.targeting), types = Array.isArray(separated) ? separated : [];
      if (!types.length) return targeting;
      // Snap keeps more than 500 locations outside the ad squad, but takes them in one piece for a new one.
      if (types.some(type => type !== 'GEO')) invalid(`Snapchat ad squad "${String(row.name)}" has long targeting lists (${types.join(', ')}) that Adport cannot copy.`);
      const specs = await client.collection(`adsquads/${String(row.id)}/targeting_specs`, 'targeting_specs', 'targeting_spec', rowSchema), geos = specs.filter(spec => spec.type === 'GEO' && spec.container_id === row.id).flatMap(spec => Array.isArray(spec.geos) ? spec.geos : []);
      if (!geos.length) throw new AdportError('PROVIDER_ERROR', `Snapchat did not return the locations of ad squad "${String(row.name)}".`);
      return { ...targeting, geos };
    };

    const source = async (level: CopyLevel, row: Row, campaign?: Row): Promise<CopySource> => {
      const name = String(row.name ?? row.id), notices: string[] = [];
      let settings: Row, budgets: CopySource['budgets'], parentId: string | undefined, dated = true;
      if (level === 'campaign') {
        if (row.buy_model === 'RESERVED' || isSet(row.reserved_type)) invalid(`Snapchat campaign "${name}" is a Reach & Frequency campaign. Snapchat allows changes to those only in Ads Manager.`);
        const promotes = [row.objective, record(row.objective_v2_properties).promotion_type].find(value => value === 'PROMOTE_STORIES' || value === 'PROMOTE_PLACES');
        if (promotes) invalid(`Snapchat does not create campaigns with the objective ${String(promotes)} through its API.`);
        settings = { ...pick(row, CAMPAIGN), buy_model: 'AUCTION' };
        budgets = [...budget(row, 'daily_budget_micro', 'daily'), ...budget(row, 'lifetime_spend_cap_micro', 'total')];
      } else if (level === 'ad_group') {
        parentId = String(row.campaign_id);
        if (row.delivery_constraint === 'REACH_AND_FREQUENCY' || isSet(row.reach_and_frequency_status)) invalid(`Snapchat ad squad "${name}" has a Reach & Frequency booking. Snapchat allows changes to those only in Ads Manager.`);
        if (row.bid_strategy === 'MIN_ROAS') invalid(`Snapchat ad squad "${name}" bids with MIN_ROAS, which Snapchat has ended. Change its bid strategy first.`);
        const product = record(row.product_properties), skan = record(row.skadnetwork_properties), location = await conversionLocation(String(row.id)), shared = smart(campaign!);
        if (lifetime(campaign!)) sharingLifetime.add(String(row.id)); else sharingLifetime.delete(String(row.id));
        settings = {
          ...pick(row, AD_SQUAD), targeting: await targetingOf(row), ...(row.bid_strategy !== 'AUTO_BID' && micros(row, 'bid_micro') ? { bid_micro: micros(row, 'bid_micro') } : {}), ...(shared ? {} : pick(row, AD_SQUAD_BUDGET)),
          ...(isSet(product.product_set_id) ? { product_properties: { product_set_id: product.product_set_id } } : {}),
          ...(skan.status === 'ENROLLED' ? { skadnetwork_properties: { enroll_action: 'OPT_IN', ...(typeof skan.enable_skoverlay === 'boolean' ? { enable_skoverlay: skan.enable_skoverlay } : {}) } } : {}),
          ...(location ? { conversion_location: location } : {}),
        };
        if (skan.status === 'ENROLLED') notices.push('Every ad squad with SKAdNetwork needs a free Apple campaign ID of the app. Snapchat refuses the copy when none is left.');
        budgets = [...(shared ? [] : [...budget(row, 'daily_budget_micro', 'daily'), ...budget(row, 'lifetime_budget_micro', 'total')]), ...budget(settings, 'bid_micro', 'bid')];
      } else {
        parentId = String(row.ad_squad_id);
        if (!isSet(row.creative_id)) invalid(`Snapchat ad "${name}" has no creative that a copy could use.`);
        const impressions = urls(row.third_party_paid_impression_tracking_urls), swipes = urls(row.third_party_on_swipe_tracking_urls);
        settings = { ...pick(row, ['creative_id', 'type']), ...(row.render_type === 'DYNAMIC' ? { render_type: 'DYNAMIC' } : {}), ...(impressions.length ? { third_party_paid_impression_tracking_urls: impressions } : {}), ...(swipes.length ? { third_party_on_swipe_tracking_urls: swipes } : {}) };
        dated = isSet(row.end_time) || Date.parse(String(row.start_time)) > Date.now();
      }
      const unknown = Object.keys(row).filter(key => !COMMON.includes(key) && !KNOWN[level].includes(key) && isSet(row[key]) && row[key] !== false);
      if (unknown.length) notices.push(`Adport does not know these Snapchat settings and does not copy them: ${unknown.join(', ')}.`);
      return {
        id: String(row.id), name, active: row.status === 'ACTIVE', settings, ...(parentId ? { parentId } : {}), ...(budgets?.length ? { budgets } : {}),
        ...(dated ? { schedule: { ...(typeof row.start_time === 'string' ? { start: row.start_time } : {}), end: typeof row.end_time === 'string' ? row.end_time : null } } : {}), ...(notices.length ? { notices } : {}),
      };
    };

    return {
      platform: 'Snapchat', labels: LABELS,
      async read(level, id) {
        if (!snapchatId.safeParse(id).success) invalid(`This is not a Snapchat ${LABELS[level]} ID.`);
        // A plan is made again before it is applied, and must then see what is there now.
        rows.clear(); locations = undefined;
        const row = await get(level, id);
        if (row.deleted === true) invalid(`Snapchat ${LABELS[level]} "${String(row.name ?? id)}" is deleted and cannot be copied or used for a copy.`);
        return source(level, row, level === 'ad_group' ? await get('campaign', String(row.campaign_id)) : undefined);
      },
      async children(level, from, limit) {
        const below = level === 'campaign' ? 'ad_group' as const : 'ad' as const, key = level === 'campaign' ? 'campaign_id' : 'ad_squad_id';
        const found = await client.collection(`${PLURAL[level]}/${from.id}/${PLURAL[below]}`, PLURAL[below], SINGULAR[below], rowSchema, { limit: '1000' });
        if (found.some(row => row[key] !== from.id)) throw new AdportError('PROVIDER_ERROR', 'snapchat: list returned another parent');
        const items: Array<{ level: 'ad_group' | 'ad'; source: CopySource }> = [];
        for (const row of found.filter(row => row.deleted !== true).slice(0, limit)) items.push({ level: below, source: await source(below, row, from.settings) });
        return items;
      },
      async fits(level, from, parent) {
        if (from.parentId === parent.id) return;
        if (level === 'ad') {
          const own = await get('ad_group', from.parentId!);
          if (own.type !== parent.settings.type) invalid(`Snapchat ad squad "${parent.name}" is for ${String(parent.settings.type)}, and this ad for ${String(own.type)}.`);
          if ((from.settings.render_type === 'DYNAMIC') !== Boolean(parent.settings.product_properties)) invalid('Snapchat does not mix product ads with other ads in one ad squad.');
          return;
        }
        const own = await get('campaign', from.parentId!), other = parent.settings;
        if (smart(own) !== smart(other) || lifetime(own) !== lifetime(other) || smart(other) && !equal(own.shared_properties, other.shared_properties)) invalid('One of the two Snapchat campaigns uses Smart Budgets with settings that this ad squad does not have. Choose a campaign with the same budget settings.');
        if (!equal(own.mobile_app_properties, other.mobile_app_properties)) invalid('The two Snapchat campaigns measure app installs differently. Choose a campaign with the same app and attribution.');
        if (from.settings.product_properties && !equal(own.product_properties, other.product_properties)) invalid('This Snapchat ad squad shows products of a catalog that the chosen campaign does not use.');
      },
      check(level, from, into) {
        if (!entityName(375).safeParse(into.name).success) invalid(`Snapchat needs a name of up to 375 characters on one line. This ${LABELS[level]} name does not fit: "${into.name}".`);
        if (level === 'ad_group' && (from.settings.lifetime_budget_micro || sharingLifetime.has(from.id)) && !into.end) invalid(`Snapchat ad squad "${from.name}" has a lifetime budget and needs an end. Pass end_time.`);
        if (level !== 'ad' && into.end && !into.start && Date.parse(into.end) <= Date.now() + START_DELAY_MS) invalid(`Snapchat ${LABELS[level]} "${from.name}" would end before it can start. Pass a later end_time.`);
      },
      async create(level, from, into: CopyInto) {
        const { conversion_location: location, ...settings } = from.settings, fields: Row = { ...settings, name: into.name, status: into.active ? 'ACTIVE' : 'PAUSED' };
        const parentKey = level === 'campaign' ? 'ad_account_id' : level === 'ad_group' ? 'campaign_id' : 'ad_squad_id', parentId = level === 'campaign' ? accountId : into.parentId!;
        fields[parentKey] = parentId;
        if (from.schedule) {
          // Campaigns need a start. An ad without one starts with its ad squad.
          const start = into.start ?? (level === 'ad' ? undefined : new Date(Date.now() + START_DELAY_MS).toISOString());
          if (start) fields.start_time = start;
          if (into.end) fields.end_time = into.end;
        }
        const path = level === 'campaign' ? `adaccounts/${accountId}/campaigns` : level === 'ad_group' ? `campaigns/${parentId}/adsquads` : `adsquads/${parentId}/ads`;
        const { items } = await client.mutation(path, 'POST', { [PLURAL[level]]: [fields] }, PLURAL[level], SINGULAR[level], rowSchema), row = items[0];
        if (items.length !== 1 || !row || row[parentKey] !== parentId || row.status !== fields.status) throw new AdportError('PROVIDER_ERROR', `Snapchat did not confirm the new ${LABELS[level]}${row ? ` ${row.id}` : ''}. Check it in Snapchat Ads Manager before you try again.`, { resource_ids: items.map(item => item.id) });
        if (location) {
          try { await client.mutation(`adsquads/${row.id}/ad_squad_ui_render_data`, 'POST', { ad_squad_ui_render_data: [{ conversion_location: location }] }, 'ad_squad_ui_render_data', 'ad_squad_ui_render_data', z.looseObject({})); }
          catch { throw new AdportError('PROVIDER_ERROR', `Snapchat created ad squad ${row.id} without its conversion location ${String(location)}. Set it in Snapchat Ads Manager.`, { resource_ids: [row.id] }); }
        }
        return row.id;
      },
    };
  };
}
