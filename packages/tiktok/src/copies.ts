import { AdportError, type CopyInto, type CopyLevel, type CopySource, type CopyTarget } from '@adport/core';
import type { TikTokClient } from './client.js';
import { profileNotices, withoutNulls } from './profiles.js';
import { closingCampaignNotice, isSmartPlus, newRequestId, type CreativePayload } from './smart-plus.js';

type Row = Record<string, unknown>;
interface List { list?: Row[]; page_info?: { total_page?: number } }
/** into: the campaign that an ad group is copied to, when it is another one. */
interface Known { smart: boolean; row: Row; campaign: Row; into?: Row }
const invalid: (message: string) => never = message => { throw new AdportError('INVALID_INPUT', `tiktok: ${message}`); };
const words = (text: string) => text.trim().split(/\s+/);
const ENTITY = { campaign: 'campaign', ad_group: 'adgroup', ad: 'ad' } as const, LABELS = { campaign: 'campaign', ad_group: 'ad group', ad: 'ad' } as const;
const PAGE = 100, UTC = (iso: string) => new Date(iso).toISOString().slice(0, 19).replace('T', ' '), DYNAMIC_DAILY = 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET';
/** From this day TikTok accepts no new manual sales, app and lead campaigns, and nothing new in existing ones. */
const MANUAL_CLOSES = Date.UTC(2027, 0, 1);

// Fields that the create endpoints accept and the matching read returns.
const CAMPAIGN = words(`objective_type app_promotion_type virtual_objective_type sales_destination is_search_campaign campaign_type app_id is_advanced_dedicated_campaign disable_skan_campaign campaign_app_profile_page_state
  campaign_product_source catalog_enabled special_industries budget_optimize_on budget_mode budget rta_id rta_bid_enabled rta_product_selection_enabled po_number`);
const SMART_CAMPAIGN = words(`objective_type app_promotion_type sales_destination is_search_campaign catalog_enabled catalog_type customer_lifecycle_strategy excluded_audience_ids campaign_type is_promotional_campaign app_id
  gaming_ad_compliance_agreement campaign_app_profile_page_state disable_skan_campaign special_industries budget_optimize_on budget_mode budget_auto_adjust_strategy budget scale_budget_setting po_number rta_id rta_bid_enabled rta_product_selection_enabled`);
const AUDIENCE = words(`shopping_ads_retargeting_type shopping_ads_retargeting_actions_days included_custom_actions excluded_custom_actions shopping_ads_retargeting_custom_audience_relation location_ids zipcode_ids languages gender age_groups
  spending_power household_income audience_ids smart_audience_enabled excluded_audience_ids interest_category_ids interest_keyword_ids purchase_intention_keyword_ids actions smart_interest_behavior_enabled included_pangle_audience_package_ids
  excluded_pangle_audience_package_ids operating_systems min_android_version min_ios_version device_model_ids network_types carrier_ids isp_ids device_price_ranges blocked_pangle_app_ids`);
const SHARED_GROUP = words(`product_source catalog_id catalog_authorized_bc_id promotion_type promotion_target_type messaging_app_type messaging_app_account_id message_event_set_id app_id pixel_id optimization_event custom_conversion_id app_config
  identity_id identity_type identity_authorized_bc_id deep_funnel_optimization_status deep_funnel_event_source deep_funnel_event_source_id deep_funnel_optimization_event placement_type placements tiktok_subplacements automated_keywords_enabled search_keywords
  comment_disabled video_download_disabled share_disabled budget_mode budget dayparting optimization_goal bid_type bid_price conversion_bid_price deep_bid_type roas_bid vbo_window click_attribution_window engaged_view_attribution_window
  view_attribution_window attribution_event_count billing_event is_hfss is_lhf_compliance`);
const GROUP = [...SHARED_GROUP, ...AUDIENCE, ...words(`shopping_ads_type store_id store_authorized_bc_id phone_region_code phone_region_calling_code phone_number promotion_website_type search_result_enabled ios14_targeting audience_type audience_rule
  contextual_tag_ids brand_safety_type brand_safety_partner category_exclusion_ids vertical_sensitivity_id secondary_optimization_event frequency frequency_schedule bid_display_mode pacing statistic_type adgroup_app_profile_page_state`)];
const SMART_GROUP = [...SHARED_GROUP, ...words(`optimization_locations gaming_ad_compliance_agreement minis_id app_attribution_source app_data_source native_series_id drama_selling_setting zalo_id_type phone_info value_rule_set_id
  targeting_optimization_mode suggestion_audience_enabled targeting_spec budget_auto_adjust_strategy scale_budget_setting min_budget movie_premiere_date organic_comment_disabled`)];
const AD = words(`ad_format identity_type identity_id identity_authorized_bc_id catalog_id product_specific_type item_group_ids product_set_id sku_ids vehicle_ids showcase_products vertical_video_strategy dynamic_format video_id image_ids carousel_image_index
  end_card_cta product_display_field_list auto_disclaimer_types music_id tiktok_item_id promotional_music_disabled item_duet_status item_stitch_status dark_post_status shopping_ads_video_package_id ad_text ad_texts call_to_action call_to_action_id card_id
  landing_page_url utm_params page_id cpp_url tiktok_page_category phone_region_code phone_region_calling_code phone_number creative_auto_enhancement_strategy_list deeplink deeplink_type deeplink_format_type shopping_ads_deeplink_type deeplink_utm_params
  shopping_ads_fallback_type fallback_type dynamic_destination auto_message_id aigc_disclosure_type disclaimer_type disclaimer_text disclaimer_clickable_texts tracking_pixel_id tracking_app_id tracking_offline_event_set_ids tracking_message_event_set_id
  viewability_postbid_partner viewability_vast_url brand_safety_postbid_partner brand_safety_vast_url impression_tracking_url click_tracking_url playable_url creative_type app_name display_name avatar_icon_web_uri creative_authorized`);
const SMART_AD = words(`creative_list playable_list ad_text_list auto_message_list call_to_action_list interactive_add_on_list end_card_list page_list landing_page_url_list custom_product_page_list deeplink_list multi_dest_list disclaimer ad_configuration`);
/** The same for fields inside fields. audience_rule is free-form and copied whole. */
const INSIDE: Record<string, string[]> = Object.fromEntries(Object.entries({
  scale_budget_setting: 'increase_budget target_cpa', app_config: 'app_id', search_keywords: 'keyword match_type keyword_bid_type keyword_bid', included_custom_actions: 'code days', excluded_custom_actions: 'code days',
  actions: 'action_scene action_period video_user_actions action_category_ids', optimization_locations: 'promotion_type promotion_target_type optimization_event', drama_selling_setting: 'distribution_link type',
  phone_info: 'phone_region_code phone_region_calling_code phone_number', targeting_spec: `app_targeting_type spc_audience_age app_install_status ${AUDIENCE.join(' ')}`,
  showcase_products: 'item_group_id store_id catalog_id', utm_params: 'key value', deeplink_utm_params: 'key value', disclaimer_text: 'text', disclaimer_clickable_texts: 'text url',
  creative_list: 'creative_info', creative_info: 'ad_format material_name video_info thumbnail_mode image_info music_info aigc_disclosure_type tiktok_item_id identity_type identity_id identity_authorized_bc_id media_tag',
  video_info: 'video_id file_name', image_info: 'web_uri', music_info: 'music_id', playable_list: 'playable_url', ad_text_list: 'ad_text', auto_message_list: 'auto_message_id', call_to_action_list: 'call_to_action', interactive_add_on_list: 'card_id',
  end_card_list: 'end_card_id', page_list: 'page_id', landing_page_url_list: 'landing_page_url', custom_product_page_list: 'custom_product_page_url', deeplink_list: 'deeplink deeplink_type', multi_dest_list: 'dest_type landing_page_url page_id auto_message_id',
  disclaimer: 'disclaimer_type disclaimer_text disclaimer_clickable_texts',
  ad_configuration: `identity_type identity_id identity_authorized_bc_id dark_post_status product_specific_type product_set_id product_ids sku_ids catalog_creative_toggle catalog_creative_info creative_auto_add_toggle auto_add_rule creative_reco_config
    creative_auto_enhancement_strategy_list deeplink_utm_params end_card_cta product_display_field_list auto_disclaimer_types utm_params fallback_type product_info product_info_enabled call_to_action_id phone_info tracking_info`,
  catalog_creative_info: 'catalog_media_settings catalog_template_video_id catalog_carousel_settings', auto_add_rule: 'own_content_auto_add_toggle creator_content_auto_add_toggle aigc_auto_add_toggle', creative_reco_config: 'filters',
  filters: 'filter_metric filter_type in_field_values range_lower range_upper identity_additional_info', identity_additional_info: 'identity_id identity_type identity_authorized_bc_id',
  product_info: 'product_titles product_image_list selling_points catalog_tag_list product_card_type promo_info_list', product_image_list: 'web_uri',
  promo_info_list: 'discount_type discount_value discount_currency promo_code minimum_purchase_type minimum_purchase_value minimum_purchase_currency valid_start_time valid_end_time',
  tracking_info: `viewability_postbid_partner viewability_vast_url brand_safety_postbid_partner brand_safety_vast_url impression_tracking_url click_tracking_url tracking_app_id tracking_pixel_id tracking_offline_event_set_ids tracking_message_event_set_id
    app_tracking_info_list`, app_tracking_info_list: 'app_type app_id impression_tracking_url click_tracking_url',
}).map(([key, fields]) => [key, words(fields)]));

/** Returned by TikTok, but set or worked out by TikTok, or handled below. Anything else that is set and not copied is named in a notice. */
const DERIVED = new Set(words(`advertiser_id campaign_id campaign_name campaign_system_origin campaign_automation_type is_smart_performance_campaign adgroup_id adgroup_name ad_id ad_id_v2 ad_name smart_plus_ad_id create_time modify_time operation_status
  secondary_status effective_status is_new_structure objective bid_align_type postback_window_mode current_budget smart_plus_adgroup_mode schedule_type schedule_start_time schedule_end_time app_type app_download_url ios14_quota_type feed_type category_id
  creative_material_mode split_test_status bid_display_mode skip_learning_phase smb_compensation_conversion saved_audience_id vast_moat_enabled branded_content_disabled profile_image_url is_aco ad_material_id smart_plus_creative_id material_operation_status
  audit_status reject_info delivery_mode conversion_window`));
const DERIVED_AT: Record<string, Set<string>> = {
  // The bid settings of a campaign and the optimization event of an ad repeat those of the ad groups.
  campaign: new Set(words('bid_type deep_bid_type roas_bid optimization_goal is_advanced_dedicated_campaign')), ad_group: new Set(words('search_result_enabled pacing promotion_website_type')), ad: new Set(words('optimization_event share_disabled comment_disabled video_download_disabled')),
};
/** What TikTok answers when the setting is not used. */
const NOT_USED: Record<string, string> = { deeplink_format_type: 'NONE', shopping_ads_deeplink_type: 'NONE', shopping_ads_fallback_type: 'DEFAULT', brand_safety_type: 'NO_BRAND_SAFETY', shopping_ads_retargeting_type: 'OFF' };
/** Off differs from not sent here, because TikTok may turn these on by itself. */
const SAID_WHEN_OFF = ['budget_optimize_on', 'search_result_enabled', 'comment_disabled', 'video_download_disabled'];
const CALLED: Record<string, string> = {
  auto_targeting_enabled: 'automatic targeting', targeting_expansion: 'targeting expansion', split_test_group_id: 'the split test', scheduled_budget: 'the scheduled budget change', compensation_activity: 'the performance protection offer',
  incentive_offer_type: 'the ad credit offer', brand_safety_type: 'the inventory filter', category_exclusion_ids: 'the excluded content categories', inventory_filter_enabled: 'the inventory filter',
};

const blank = (key: string, value: unknown): boolean => value === undefined || value === null || value === '' || value === 'UNSET' || value === 'INVALID' || NOT_USED[key] === value || key.endsWith('_id') && String(value) === '0' || typeof value === 'object' && !Object.keys(value).length;
const used = (key: string, value: unknown): boolean => !blank(key, value) && value !== false && value !== 0 && (typeof value !== 'object' || Object.entries(value as object).some(([inner, item]) => used(Array.isArray(value) ? key : inner, item)));

/** Takes the listed fields and names every other one that is set. */
function take(row: Row, fields: readonly string[], ignored: (key: string) => boolean, lost: Set<string>): Row {
  const inside = (key: string, value: unknown): unknown => Array.isArray(value) ? value.map(item => inside(key, item)).filter(item => !blank(key, item)) : value && typeof value === 'object' && INSIDE[key] ? take(value as Row, INSIDE[key], ignored, lost) : value;
  for (const [key, value] of Object.entries(row)) if (!fields.includes(key) && !ignored(key) && used(key, value)) lost.add(CALLED[key] ?? key.replaceAll('_', ' '));
  return Object.fromEntries(fields.flatMap(key => { const value = inside(key, row[key]); return blank(key, value) ? [] : [[key, value]]; }));
}
const without = (row: Row, ...keys: string[]): Row => Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));
const budget = (row: Row): NonNullable<CopySource['budgets']> => Number(row.budget) && row.budget_mode !== 'BUDGET_MODE_INFINITE' ? [{ kind: row.budget_mode === 'BUDGET_MODE_TOTAL' ? 'total' : 'daily', micros: Math.round(Number(row.budget) * 1_000_000) }] : [];
const risingBudget = (row: Row, label: string): string[] => row.budget_auto_adjust_strategy === 'AUTO_BUDGET_INCREASE' ? [`TikTok may raise the daily budget of ${label} by itself, by 20% up to 10 times a day, as in the original.`]
  : row.budget_auto_adjust_strategy === 'SCALE_BUDGET' ? [`TikTok may raise the daily budget of ${label} by ${(row.scale_budget_setting as Row | undefined)?.increase_budget ?? 'the set amount'}, as in the original.`] : [];

/** Fields that are always sent when they are false, and none that only repeat a default. */
const settled = (body: Row): Row => Object.fromEntries(Object.entries(body).filter(([key, value]) => SAID_WHEN_OFF.includes(key) || key === 'carousel_image_index' || value !== false && value !== 0));

function campaignSource(row: Row, smart: boolean): CopySource {
  const name = String(row.campaign_name), label = `campaign "${name}"`, lost = new Set<string>();
  const settings = settled(take(row, smart ? SMART_CAMPAIGN : CAMPAIGN, key => DERIVED.has(key) || DERIVED_AT.campaign!.has(key), lost));
  // Smart+ shares the campaign budget across ad groups unless this is false.
  if (smart) settings.budget_optimize_on = row.budget_optimize_on === true;
  return {
    id: String(row.campaign_id), name, active: row.operation_status === 'ENABLE', budgets: budget(row), settings,
    notices: [...risingBudget(row, label), ...(closes(row) ? ['From January 1, 2027 TikTok accepts no new ad groups or ads in manual sales, app and lead campaigns, so nothing can be added to the copy from then on.'] : []), ...[...lost].map(item => `Not copied: ${item} of ${label}.`)],
  };
}
const closes = (campaign: Row) => closingCampaignNotice(campaign).length > 0;

/** With automatic targeting TikTok uses only these, and the others only as suggestions. It returns the ones it ignores too. */
const AUTOMATIC = words('app_targeting_type location_ids zipcode_ids spc_audience_age languages operating_systems excluded_audience_ids audience_ids gender blocked_pangle_app_ids app_install_status'), SUGGESTED = words('age_groups interest_category_ids interest_keyword_ids');

function groupSource(row: Row, smart: boolean, campaign: Row): CopySource {
  const name = String(row.adgroup_name), label = `ad group "${name}"`, lost = new Set<string>(), spec = (row.targeting_spec ?? {}) as Row, shared = campaign.budget_optimize_on === true, forever = row.schedule_type === 'SCHEDULE_FROM_NOW';
  let settings = settled(take({ ...row, ...(Array.isArray(row.placement_type) ? { placement_type: row.placement_type[0] } : {}), ...(smart ? { targeting_spec: spec.brand_safety_type === 'EXPANDED_INVENTORY' ? without(spec, 'brand_safety_type') : spec } : {}) },
    smart ? SMART_GROUP : GROUP, key => DERIVED.has(key) || smart && DERIVED_AT.ad_group!.has(key), lost));
  if (settings.placement_type === 'PLACEMENT_TYPE_AUTOMATIC') settings = without(settings, 'placements');
  if (settings.bid_display_mode !== 'CPV') settings = without(settings, 'bid_display_mode');
  if (Array.isArray(settings.search_keywords)) settings.search_keywords = settings.search_keywords.map((item: Row) => item.keyword_bid_type === 'CUSTOM' ? item : without(item, 'keyword_bid'));
  if (smart) {
    const mode = String(row.targeting_optimization_mode ?? 'AUTOMATIC'), suggests = row.suggestion_audience_enabled === true, targeting = (settings.targeting_spec ?? {}) as Row;
    settings = { ...settings, targeting_optimization_mode: mode, ...(mode === 'AUTOMATIC' ? { suggestion_audience_enabled: suggests } : {}), targeting_spec: mode === 'AUTOMATIC' ? Object.fromEntries(Object.entries(targeting).filter(([key]) => AUTOMATIC.includes(key) || key.startsWith('shopping_ads_') || key.endsWith('_custom_actions') || suggests && SUGGESTED.includes(key))) : without(targeting, 'spc_audience_age') };
    if (shared) settings = without(settings, 'budget_mode', 'budget', 'budget_auto_adjust_strategy', 'scale_budget_setting', 'min_budget');
  }
  // TikTok requires both fields and ignores them when the campaign shares its budget.
  else if (shared) settings = { ...settings, budget_mode: row.budget_mode ?? 'BUDGET_MODE_INFINITE', budget: 0 };
  const bids = [row.bid_price, row.conversion_bid_price, Math.max(0, ...((settings.search_keywords ?? []) as Row[]).map(item => Number(item.keyword_bid) || 0))].map(Number).filter(bid => bid > 0);
  const time = (value: unknown) => typeof value === 'string' && value ? new Date(`${value.replace(' ', 'T')}Z`).toISOString() : undefined, start = time(row.schedule_start_time);
  return {
    id: String(row.adgroup_id), name, parentId: String(row.campaign_id), active: row.operation_status === 'ENABLE', settings,
    budgets: [...(shared ? [] : budget(row)), ...bids.map(bid => ({ kind: 'bid' as const, micros: Math.round(bid * 1_000_000) }))],
    schedule: { ...(start ? { start } : {}), end: forever ? null : time(row.schedule_end_time) ?? null },
    notices: [
      ...(shared ? [] : risingBudget(row, label)), ...(blank('saved_audience_id', row.saved_audience_id ?? spec.saved_audience_id) ? [] : [`The copy of ${label} gets the settings of its saved audience, but not the link to it.`]),
      ...[...lost].map(item => `Not copied: ${item} of ${label}.`),
    ],
  };
}

const profile = (identity: unknown) => ['TT_USER', 'BC_AUTH_TT', 'AUTH_CODE'].includes(String(identity));

function adSource(row: Row): CopySource {
  const name = String(row.ad_name || row.ad_id), label = `ad "${name}"`, lost = new Set<string>(), product = ['catalog_id', 'store_id', 'item_group_ids', 'showcase_products', 'product_set_id'].some(key => used(key, row[key]));
  if (row.is_aco === true) invalid(`${label} is an automated ad, whose parts TikTok does not return, so Adport cannot copy it. Copy it in TikTok Ads Manager, or leave out the ads.`);
  if (!used('ad_format', row.ad_format)) invalid(`TikTok does not return the format of ${label}, so Adport cannot copy it. Copy it in TikTok Ads Manager, or leave out the ads.`);
  const strategies = row.creative_auto_enhancement_strategy_list;
  // TikTok answers with field in some places where it expects key.
  const named = (key: string) => Array.isArray(row[key]) ? { [key]: row[key].map((item: Row) => ({ key: item.key ?? item.field, value: item.value })) } : {};
  let settings = settled(take({ ...row, ...named('utm_params'), ...named('deeplink_utm_params') }, AD, key => DERIVED.has(key) || DERIVED_AT.ad!.has(key), lost));
  if (settings.tiktok_item_id) settings = without(settings, 'video_id', 'image_ids', 'ad_text', 'ad_texts', 'music_id', 'dark_post_status'); // The post brings its own.
  if (profile(settings.identity_type)) { if (row.promotional_music_disabled === false) settings.promotional_music_disabled = false; else settings = without(settings, 'item_duet_status', 'item_stitch_status'); }
  else settings = without(settings, 'promotional_music_disabled', 'item_duet_status', 'item_stitch_status', 'dark_post_status');
  if (settings.call_to_action_id) settings = without(settings, 'call_to_action');
  if (!settings.deeplink) settings = without(settings, 'deeplink_type');
  // Left out, TikTok turns on its own choice of enhancements.
  if (Array.isArray(strategies)) settings.creative_auto_enhancement_strategy_list = strategies;
  return {
    id: String(row.ad_id), name, parentId: String(row.adgroup_id), active: row.operation_status === 'ENABLE', settings,
    notices: [...(product && !settings.landing_page_url && !settings.page_id && !settings.deeplink && !settings.tiktok_item_id ? [`TikTok does not return whether ${label} opens TikTok's own product page. Check that in the copy.`] : []), ...[...lost].map(item => `Not copied: ${item} of ${label}.`)],
  };
}

function smartAdSource(row: Row): CopySource {
  const id = String(row.smart_plus_ad_id), name = String(row.ad_name || id), label = `ad "${name}"`, lost = new Set<string>(), creatives = (row.creative_list ?? []) as Row[], on = creatives.filter(item => item.material_operation_status !== 'DISABLE'), configuration = (row.ad_configuration ?? {}) as Row;
  if (creatives.length && !on.length) invalid(`all creatives of ${label} are off, and TikTok would turn them on in a copy. Turn one on first, or leave out the ads.`);
  const settings = take({ ...row, creative_list: on }, SMART_AD, key => DERIVED.has(key), lost);
  // Only a TikTok profile belongs to the single creative. A custom name belongs to the whole ad.
  const { identity_type, identity_id } = ((settings.creative_list ?? []) as Array<{ creative_info?: Row }>).map(item => item.creative_info ?? {}).find(info => info.identity_type === 'CUSTOMIZED_USER') ?? {};
  if (identity_type) {
    settings.creative_list = (settings.creative_list as Array<{ creative_info?: Row }>).map(item => item.creative_info?.identity_type === identity_type ? { creative_info: without(item.creative_info!, 'identity_type', 'identity_id') } : item);
    settings.ad_configuration = { identity_type, identity_id, ...settings.ad_configuration as Row | undefined };
  }
  if (Array.isArray(configuration.creative_auto_enhancement_strategy_list)) settings.ad_configuration = { ...settings.ad_configuration as Row | undefined, creative_auto_enhancement_strategy_list: configuration.creative_auto_enhancement_strategy_list };
  return {
    id, name, parentId: String(row.adgroup_id), active: row.operation_status === 'ENABLE', settings,
    notices: [...(on.length < creatives.length ? [`${creatives.length - on.length} of ${creatives.length} creatives of ${label} are off and not copied, because TikTok would turn them on.`] : []), ...[...lost].map(item => `Not copied: ${item} of ${label}.`)],
  };
}

/** Who each creative of an ad runs as, for the check of the TikTok profile. */
const creativesOf = (row: Row, smart: boolean): CreativePayload[] => {
  const base = withoutNulls(row.ad_configuration) as Row, all = smart ? ((row.creative_list ?? []) as Row[]).map(item => ({ ...base, ...withoutNulls(item.creative_info) as Row })) : [row];
  return (smart && !all.length ? [base] : all).filter(item => used('identity_id', item.identity_id)) as unknown as CreativePayload[];
};

/**
 * Copies by creating again. TikTok's own copy tasks are open to selected apps only.
 * Fields and rules: campaign, adgroup and ad /get and /create of the v1.3 reference, and the same under smart_plus, read on 2026-12-26.
 */
export function tiktokCopies(client: TikTokClient, currencyOf: (account: string) => Promise<string | undefined>): (accountId: string) => CopyTarget {
  return account => {
    const known = new WeakMap<CopySource, Known>(); let currency: Promise<string | undefined> | undefined;
    const about = (source: CopySource): Known => known.get(source) ?? invalid('this copy was not read from TikTok.');
    const priced = async (source: CopySource, facts: Known): Promise<CopySource> => {
      const unit = source.budgets?.length ? await (currency ??= currencyOf(account)) : undefined, result = unit ? { ...source, budgets: source.budgets!.map(item => ({ ...item, currency: unit })) } : source;
      known.set(result, facts); return result;
    };
    const mine = (row: Row) => (row.advertiser_id === undefined || String(row.advertiser_id) === account) && row.operation_status !== 'DELETE' && !String(row.secondary_status ?? '').endsWith('_DELETE');
    const page = async (path: string, filtering: Row, number = 1) => { const data = await client.get<List>(path, { advertiser_id: account, filtering, page: number, page_size: PAGE }, { longIds: true }); return { rows: (data.list ?? []).map(row => withoutNulls(row) as Row), pages: data.page_info?.total_page ?? 1 }; };
    const all = async (path: string, filtering: Row, limit: number) => {
      const rows: Row[] = [];
      for (let number = 1, pages = 1; number <= pages && rows.length < limit; number++) { const next = await page(path, filtering, number); pages = next.pages; rows.push(...next.rows.filter(mine)); }
      return rows.slice(0, limit);
    };
    const one = async (level: CopyLevel, id: string): Promise<Row> => {
      const entity = ENTITY[level], missing = () => invalid(`${LABELS[level]} ${id} was not found in the selected advertiser${level === 'ad' ? '. Reports show the creatives of an Upgraded Smart+ ad; take the ad ID from tiktok_ads' : ''}`);
      const key = (row: Row) => String(level === 'ad' ? isSmartPlus(row) ? row.smart_plus_ad_id ?? row.ad_id_v2 : row.ad_id : row[`${entity}_id`]);
      const row = (await page(`${entity}/get`, { [level === 'ad' ? 'ad_ids_v2' : `${entity}_ids`]: [id] })).rows.find(item => key(item) === id);
      if (!row || !mine(row)) return missing();
      if (!isSmartPlus(row)) return row;
      // The general endpoints return only some settings of Upgraded Smart+.
      const smart = level === 'ad' ? 'smart_plus_ad' : entity, detail = (await page(`smart_plus/${entity}/get`, { [`${smart}_ids`]: [id] })).rows.find(item => String(item[`${smart}_id`]) === id);
      return detail && mine(detail) ? { ...detail, campaign_automation_type: row.campaign_automation_type } : missing();
    };
    // Read anew each time: applying plans a second time and has to notice a change.
    const campaign = async (id: string): Promise<Known> => {
      const row = await one('campaign', id);
      const smart = isSmartPlus(row), label = `campaign "${row.campaign_name}"`;
      const reason = !smart && (row.campaign_automation_type === 'SMART_PLUS' || row.is_smart_performance_campaign === true) ? 'is a Smart+ campaign of the old kind, which TikTok no longer creates'
        : row.campaign_system_origin === 'PROMOTE' ? 'comes from Promote in the TikTok app, which TikTok does not create for other apps'
          : row.objective_type === 'RF_REACH' || used('rf_campaign_type', row.rf_campaign_type) ? 'buys reach at a reserved price, which has to be booked anew' : undefined;
      if (reason) invalid(`${label} ${reason}. Create a new campaign instead.`);
      if (closes(row) && Date.now() >= MANUAL_CLOSES) invalid(`${label} is a manual campaign for sales, an app or leads. TikTok accepts nothing new of this kind since January 1, 2027. Create a new campaign with tiktok_create_campaign.`);
      return { smart, row, campaign: row };
    };
    const profiles = async (rows: Row[], group: Row, smart: boolean) => (await profileNotices(client, account, group, smart, rows.flatMap(row => creativesOf(row, smart)))).map(notice => notice.replace(/^! /, ''));
    const group = async (row: Row, facts: Known) => priced(groupSource(row, facts.smart, facts.campaign), { ...facts, row });

    const target: CopyTarget = {
      platform: 'TikTok', labels: LABELS,
      async read(level, id) {
        if (level === 'campaign') { const facts = await campaign(id); return priced(campaignSource(facts.row, facts.smart), facts); }
        const row = await one(level, id), facts = await campaign(String(row.campaign_id));
        if (level === 'ad_group') return group(row, facts);
        const source = facts.smart ? smartAdSource(row) : adSource(row); known.set(source, { ...facts, row }); return source;
      },
      async children(level, source, limit) {
        const facts = about(source), prefix = facts.smart ? 'smart_plus/' : '';
        if (level === 'campaign') return Promise.all((await all(`${prefix}adgroup/get`, { campaign_ids: [source.id] }, limit)).map(async row => ({ level: 'ad_group' as const, source: await group(row, facts) })));
        const rows = await all(`${prefix}ad/get`, { adgroup_ids: [source.id] }, limit), checked = await profiles(rows, facts.row, facts.smart);
        return rows.map((row, index) => {
          const ad = facts.smart ? smartAdSource(row) : adSource(row), result = index ? ad : { ...ad, notices: [...ad.notices ?? [], ...checked] };
          known.set(result, { ...facts, row }); return { level: 'ad' as const, source: result };
        });
      },
      async fits(level, source, parent) {
        const from = about(source), to = about(parent), other = source.parentId !== parent.id;
        const differs = (left: Row, right: Row, fields: string) => words(fields).find(key => used(key, left[key]) !== used(key, right[key]) || used(key, left[key]) && String(left[key]) !== String(right[key]));
        if (from.smart !== to.smart) invalid(`${LABELS[level]} "${source.name}" is ${from.smart ? 'Upgraded Smart+' : 'manual'} and ${level === 'ad' ? 'ad group' : 'campaign'} "${parent.name}" is not. TikTok does not mix the two.`);
        if (level === 'ad_group') {
          const field = other && differs(from.campaign, to.campaign, 'objective_type app_promotion_type sales_destination virtual_objective_type is_search_campaign catalog_enabled catalog_type campaign_type campaign_product_source budget_optimize_on');
          if (field) invalid(`campaign "${parent.name}" has another ${field === 'budget_optimize_on' ? 'budget setup: only one of the two shares its budget across ad groups' : `${field.replaceAll('_', ' ')} than the campaign of ad group "${source.name}"`}. Choose a campaign of the same kind, or copy the whole campaign.`);
          if (to.campaign.smart_plus_adgroup_mode === 'SINGLE' && (await all('smart_plus/adgroup/get', { campaign_ids: [parent.id] }, 1)).length) invalid(`campaign "${parent.name}" can hold only one ad group. Copy the whole campaign instead.`);
          known.set(source, { ...from, into: to.campaign });
          return closingCampaignNotice(to.campaign).map(notice => notice.replace(/^! /, ''));
        }
        const field = other && (differs(from.campaign, to.campaign, 'objective_type is_search_campaign') ?? await one('ad_group', source.parentId!).then(home => differs(home, to.row, 'promotion_type promotion_target_type shopping_ads_type product_source catalog_id app_id')));
        if (field) invalid(`ad group "${parent.name}" has another ${field.replaceAll('_', ' ')} than the ad group of ad "${source.name}", so the ad does not fit. Choose an ad group of the same kind.`);
        return [...closingCampaignNotice(to.campaign).map(notice => notice.replace(/^! /, '')), ...await profiles([from.row], to.row, to.smart)];
      },
      check(level, source, into) {
        const facts = about(source), label = `${LABELS[level]} "${source.name}"`;
        if (width(into.name) > 512) invalid(`the name of ${label} is too long for the copy. TikTok takes up to 512 characters and counts Chinese and Japanese ones twice.`);
        if (EMOJI.test(into.name)) invalid(`TikTok takes no emoji in names. Pass another name, or rename ${label} first.`);
        if (level === 'ad_group') checkSchedule(label, into, source, facts.smart, facts.into ?? facts.campaign);
      },
      async create(level, source, into) {
        const { smart } = about(source), operation_status = into.active ? 'ENABLE' : 'DISABLE', prefix = smart ? 'smart_plus/' : '';
        if (level === 'ad') {
          const ad = { ad_name: into.name, operation_status, ...source.settings };
          const data = await client.post<Row>(`${prefix}ad/create`, { advertiser_id: account, adgroup_id: into.parentId, ...(smart ? ad : { creatives: [ad] }) });
          return idOf(smart ? data.smart_plus_ad_id : (data.ad_ids as unknown[] | undefined)?.[0], level);
        }
        const body = level === 'campaign' ? { campaign_name: into.name } : { campaign_id: into.parentId, adgroup_name: into.name, ...schedule(into) };
        const data = await client.post<Row>(`${prefix}${ENTITY[level]}/create`, { advertiser_id: account, request_id: newRequestId(), ...body, operation_status, ...source.settings });
        return idOf(data[`${ENTITY[level]}_id`], level);
      },
    };
    return target;
  };
}

function idOf(value: unknown, level: CopyLevel): string {
  if (value === undefined || value === null || value === '') throw new AdportError('PROVIDER_ERROR', `tiktok: TikTok did not return the new ${LABELS[level]}. Look for it in the account before you try again.`);
  return String(value);
}

/** Chinese and Japanese characters count twice. */
const width = (name: string) => [...name].reduce((sum, letter) => sum + (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(letter) ? 2 : 1), 0);
const EMOJI = /[\p{Emoji_Presentation}\p{Regional_Indicator}\ufe0f\u20e3]/u;

function checkSchedule(label: string, into: Pick<CopyInto, 'start' | 'end'>, source: CopySource, smart: boolean, campaign: Row): void {
  const own = campaign.budget_optimize_on === true ? undefined : source.settings.budget_mode, total = (own ?? campaign.budget_mode) === 'BUDGET_MODE_TOTAL';
  if (!into.end && (total || smart && own !== DYNAMIC_DAILY && campaign.budget_mode !== DYNAMIC_DAILY)) invalid(`${label} needs an end, because ${total ? 'it has a total budget' : 'only a dynamic daily budget can run without one in Upgraded Smart+'}. Pass end_time with a date.`);
  if (into.start && Date.parse(into.start) > Date.UTC(2028, 0, 1)) invalid(`TikTok takes no start after January 1, 2028. Pass an earlier start_time for ${label}.`);
  if (into.end && Date.parse(into.end) > Date.UTC(2038, 0, 1)) invalid(`TikTok takes no end after January 1, 2038. Pass an earlier end_time for ${label}, or null for none.`);
}

function schedule(into: CopyInto): Row {
  const schedule_start_time = UTC(into.start ?? new Date(Date.now() + 300_000).toISOString());
  return into.end ? { schedule_type: 'SCHEDULE_START_END', schedule_start_time, schedule_end_time: UTC(into.end) } : { schedule_type: 'SCHEDULE_FROM_NOW', schedule_start_time };
}
