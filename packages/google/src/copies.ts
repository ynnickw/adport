import { AdportError, asRecord as object, fromLocalTime, invalid, type CopyInto, type CopyLevel, type CopySource, type CopyTarget } from '@adport/core';
import { normalizeCustomerId, type GoogleAdsRestClient, type Row } from './client.js';

type Child = 'campaign' | 'ad_group';
interface Part { resource: string; fields: string[]; where?: string }
interface Operation { [operation: string]: { create?: Row; update?: Row; updateMask?: string } }

const camel = (name: string) => name.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
const last = (resourceName: unknown) => String(resourceName ?? '').split(/[/~]/).at(-1)!;
const list = (ids: string[]) => ids.join(', ');

/** Google rolls a request back as a whole and takes 10,000 operations in one. */
const MAX_OPERATIONS = 10_000, MAX_ROWS = 100_000, TOO_MANY = 'This has more keywords and targeting than Google takes in one request. Copy it in Google Ads.';
const CHANNELS: Record<string, string> = { SEARCH: 'Search', DISPLAY: 'Display', SHOPPING: 'Shopping' };
const BIDDING: Record<string, string> = {
  MANUAL_CPC: 'manualCpc', ENHANCED_CPC: 'manualCpc', MANUAL_CPM: 'manualCpm', PERCENT_CPC: 'percentCpc', TARGET_SPEND: 'targetSpend', TARGET_CPA: 'targetCpa', TARGET_ROAS: 'targetRoas',
  MAXIMIZE_CONVERSIONS: 'maximizeConversions', MAXIMIZE_CONVERSION_VALUE: 'maximizeConversionValue', TARGET_IMPRESSION_SHARE: 'targetImpressionShare',
};
const BIDDING_FIELDS = [
  'percent_cpc.cpc_bid_ceiling_micros', 'target_spend.cpc_bid_ceiling_micros', 'target_cpa.target_cpa_micros', 'target_cpa.cpc_bid_ceiling_micros', 'target_cpa.cpc_bid_floor_micros',
  'target_roas.target_roas', 'target_roas.cpc_bid_ceiling_micros', 'target_roas.cpc_bid_floor_micros', 'maximize_conversions.target_cpa_micros', 'maximize_conversion_value.target_roas',
  'maximize_conversion_value.target_roas_tolerance_percent_millis', 'target_impression_share.location', 'target_impression_share.location_fraction_micros', 'target_impression_share.cpc_bid_ceiling_micros',
];
/** What a create request of these campaign types can set, besides name, status, dates, budget and bidding. */
const CAMPAIGN_FIELDS = [
  'advertising_channel_type', 'contains_eu_political_advertising', 'tracking_url_template', 'final_url_suffix', 'url_custom_parameters', 'ad_serving_optimization_status', 'campaign_group', 'keyword_match_type', 'listing_type', 'payment_mode',
  'network_settings.target_google_search', 'network_settings.target_search_network', 'network_settings.target_content_network', 'network_settings.target_partner_search_network', 'network_settings.target_youtube', 'network_settings.target_google_tv_network',
  'geo_target_type_setting.positive_geo_target_type', 'geo_target_type_setting.negative_geo_target_type', 'targeting_setting.target_restrictions', 'audience_setting.use_audience_grouped', 'frequency_caps',
  'excluded_parent_asset_field_types', 'excluded_parent_asset_set_types', 'ai_max_setting.enable_ai_max', 'asset_automation_settings', 'text_guidelines.term_exclusions', 'text_guidelines.messaging_restrictions',
  'optimization_goal_setting.optimization_goal_types', 'real_time_bidding_setting.opt_in', 'vanity_pharma.vanity_pharma_display_url_mode', 'vanity_pharma.vanity_pharma_text',
  'dynamic_search_ads_setting.domain_name', 'dynamic_search_ads_setting.language_code', 'dynamic_search_ads_setting.use_supplied_urls_only',
  'shopping_setting.merchant_id', 'shopping_setting.campaign_priority', 'shopping_setting.feed_label', 'shopping_setting.enable_local', 'shopping_setting.advertising_partner_ids', 'shopping_setting.ignore_brand_exclusion_in_shopping_ads',
];
/** Read to refuse, to explain, or to choose from. */
const CAMPAIGN_FACTS = [
  'id', 'name', 'status', 'advertising_channel_sub_type', 'experiment_type', 'start_date_time', 'end_date_time', 'campaign_budget', 'labels', 'bidding_strategy', 'bidding_strategy_type',
  'manual_cpc.enhanced_cpc_enabled', 'target_spend.target_spend_micros', 'target_roas.target_roas_tolerance_percent_millis', 'shopping_setting.use_vehicle_inventory', 'hotel_setting.hotel_center_id', 'travel_campaign_settings.travel_account_id',
];
const AD_GROUP_FIELDS = [
  'type', 'cpc_bid_micros', 'cpm_bid_micros', 'percent_cpc_bid_micros', 'target_cpa_micros', 'target_roas', 'ad_rotation_mode', 'display_custom_bid_dimension', 'tracking_url_template', 'final_url_suffix', 'url_custom_parameters',
  'targeting_setting.target_restrictions', 'audience_setting.use_audience_grouped', 'optimized_targeting_enabled', 'exclude_demographic_expansion', 'excluded_parent_asset_field_types', 'excluded_parent_asset_set_types',
  'ai_max_ad_group_setting.disable_search_term_matching', 'vertical_ads_format_setting.disable_text_ads', 'vertical_ads_format_setting.enable_booking_links', 'vertical_ads_format_setting.enable_vertical_promotion_ads',
];
/** Criteria that campaigns and ad groups have in common. Google reads a location group only as a whole. */
const CRITERION_FIELDS = [
  'criterion_id', 'type', 'status', 'negative', 'bid_modifier', 'keyword.text', 'keyword.match_type', 'placement.url', 'mobile_app_category.mobile_app_category_constant', 'mobile_application.app_id', 'location.geo_target_constant',
  'age_range.type', 'gender.type', 'income_range.type', 'parental_status.type', 'youtube_video.video_id', 'youtube_channel.channel_id', 'user_list.user_list', 'topic.topic_constant', 'language.language_constant', 'user_interest.user_interest_category',
  'webpage.criterion_name', 'webpage.conditions', 'custom_affinity.custom_affinity', 'custom_audience.custom_audience', 'combined_audience.combined_audience', 'extended_demographic.extended_demographic_id', 'life_event.life_event_id',
  'brand_list.shared_set', 'video_lineup.video_lineup_id',
];
const LISTING_VALUES = [
  'product_brand.value', 'product_category.category_id', 'product_category.level', 'product_channel.channel', 'product_channel_exclusivity.channel_exclusivity', 'product_condition.condition',
  'product_custom_attribute.index', 'product_custom_attribute.value', 'product_item_id.value', 'product_type.level', 'product_type.value',
];
const CRITERIA: Record<Child, Part> = {
  campaign: { resource: 'campaign_criterion', where: "campaign_criterion.status != 'REMOVED'", fields: [
    ...CRITERION_FIELDS, 'ad_schedule.day_of_week', 'ad_schedule.start_hour', 'ad_schedule.start_minute', 'ad_schedule.end_hour', 'ad_schedule.end_minute', 'carrier.carrier_constant', 'content_label.type', 'device.type', 'ip_block.ip_address', 'location_group',
    'mobile_device.mobile_device_constant', 'operating_system_version.operating_system_version_constant', 'proximity.address.city_name', 'proximity.address.country_code', 'proximity.address.postal_code', 'proximity.address.province_code',
    'proximity.address.province_name', 'proximity.address.street_address', 'proximity.geo_point.latitude_in_micro_degrees', 'proximity.geo_point.longitude_in_micro_degrees', 'proximity.radius', 'proximity.radius_units', 'webpage_list.shared_set',
  ] },
  ad_group: { resource: 'ad_group_criterion', where: "ad_group_criterion.status != 'REMOVED'", fields: [
    ...CRITERION_FIELDS, 'labels', 'cpc_bid_micros', 'cpm_bid_micros', 'percent_cpc_bid_micros', 'final_urls', 'final_mobile_urls', 'final_url_suffix', 'tracking_url_template', 'url_custom_parameters', 'audience.audience', 'custom_intent.custom_intent',
    'retail_filter_bundle.shared_set', 'vertical_ads_item_group_rule_list.shared_set', 'entity_bid.item_code', 'listing_group.type', 'listing_group.parent_ad_group_criterion', ...LISTING_VALUES.map(field => `listing_group.case_value.${field}`),
  ] },
};
const customizer = ['customizer_attribute', 'value.type', 'value.string_value'];
/** Links and small settings that belong to a campaign or an ad group. Google adds links from other sources by itself. */
const PARTS: Record<Child, Part[]> = {
  campaign: [
    { resource: 'campaign_bid_modifier', fields: ['interaction_type.type', 'bid_modifier'] },
    { resource: 'campaign_asset', fields: ['asset', 'field_type', 'status'], where: "campaign_asset.status != 'REMOVED' AND campaign_asset.source = 'ADVERTISER'" },
    { resource: 'campaign_shared_set', fields: ['shared_set'], where: "campaign_shared_set.status = 'ENABLED'" },
    { resource: 'campaign_asset_set', fields: ['asset_set'], where: "campaign_asset_set.status = 'ENABLED'" },
    { resource: 'campaign_customizer', fields: customizer, where: "campaign_customizer.status = 'ENABLED'" },
  ],
  ad_group: [
    { resource: 'ad_group_bid_modifier', fields: ['device.type', 'bid_modifier', 'bid_modifier_source'] },
    { resource: 'ad_group_asset', fields: ['asset', 'field_type', 'status'], where: "ad_group_asset.status != 'REMOVED' AND ad_group_asset.source = 'ADVERTISER'" },
    { resource: 'ad_group_asset_set', fields: ['asset_set'], where: "ad_group_asset_set.status = 'ENABLED'" },
    { resource: 'ad_group_customizer', fields: customizer, where: "ad_group_customizer.status = 'ENABLED'" },
  ],
};
/** Ad types that Google still lets the API create in these campaigns. */
const AD_CONTENT: Record<string, { key: string; fields: string[] }> = {
  RESPONSIVE_SEARCH_AD: { key: 'responsiveSearchAd', fields: ['headlines', 'descriptions', 'path1', 'path2'] },
  EXPANDED_DYNAMIC_SEARCH_AD: { key: 'expandedDynamicSearchAd', fields: ['description', 'description2'] },
  RESPONSIVE_DISPLAY_AD: { key: 'responsiveDisplayAd', fields: [
    'headlines', 'long_headline', 'descriptions', 'business_name', 'marketing_images', 'square_marketing_images', 'logo_images', 'square_logo_images', 'youtube_videos', 'main_color', 'accent_color', 'allow_flexible_color', 'call_to_action_text',
    'price_prefix', 'promo_text', 'format_setting', 'control_spec.enable_asset_enhancements', 'control_spec.enable_autogen_video',
  ] },
  HTML5_UPLOAD_AD: { key: 'displayUploadAd', fields: ['display_upload_product_type', 'media_bundle.asset'] },
  DYNAMIC_HTML5_AD: { key: 'displayUploadAd', fields: [] },
  IMAGE_AD: { key: 'imageAd', fields: [] },
  SHOPPING_PRODUCT_AD: { key: 'shoppingProductAd', fields: [] },
};
const NAMED_ADS = ['HTML5_UPLOAD_AD', 'DYNAMIC_HTML5_AD', 'IMAGE_AD'];
const AD_FIELDS = ['final_urls', 'final_mobile_urls', 'final_app_urls', 'tracking_url_template', 'final_url_suffix', 'url_custom_parameters', 'url_collections', 'device_preference', 'synthetic_content_info.advertiser_attestation.source', 'synthetic_content_info.advertiser_attestation.status'];
const snake = (name: string) => name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
const adContentFields = [...new Set(Object.values(AD_CONTENT).flatMap(({ key, fields }) => fields.map(field => `ad.${snake(key)}.${field}`)))];

/** Google reports these on every text, but does not take them. */
const REPORTED = new Set(['assetPerformanceLabel', 'policySummaryInfo']);
/** Off is the same as not set, and campaigns that lack the feature refuse the field. */
const OFF_IS_UNSET = new Set(['targetPartnerSearchNetwork', 'targetYoutube', 'targetGoogleTvNetwork', 'excludeDemographicExpansion', 'disableSearchTermMatching', 'enableAiMax', 'optIn', 'useAudienceGrouped', 'disableTextAds', 'enableBookingLinks', 'enableVerticalPromotionAds']);

/** The settings somebody made. Google also reports unset enums, empty lists and empty messages. */
function chosen(value: unknown): unknown {
  if (Array.isArray(value)) { const items = value.map(chosen).filter(item => item !== undefined); return items.length ? items : undefined; }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).filter(([key, item]) => !REPORTED.has(key) && !(item === false && OFF_IS_UNSET.has(key))).map(([key, item]) => [key, chosen(item)] as const).filter(([, item]) => item !== undefined);
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  return value === '' || value === null || value === 'UNSPECIFIED' || value === 'UNKNOWN' ? undefined : value;
}
const pick = (value: unknown, fields: string[]): Row => {
  const wanted = new Set(fields.map(field => camel(field.split('.')[0]!)));
  return object(chosen(Object.fromEntries(Object.entries(object(value)).filter(([key]) => wanted.has(key)))));
};
const positive = (value: unknown) => Number(value ?? 0) > 0;
/** The amounts of money in a bid strategy, an ad group or a criterion. Percent CPC is a share of the price, not an amount. */
const BIDS = { cpcBidMicros: 'CPC bid', cpmBidMicros: 'CPM bid', targetCpaMicros: 'target CPA', cpcBidCeilingMicros: 'maximum CPC bid', cpcBidFloorMicros: 'minimum CPC bid' };
const bids = (values: Row, currency?: string) => Object.entries(BIDS).flatMap(([field, label]) => positive(values[field]) ? [{ kind: 'bid' as const, label, micros: Number(values[field]), ...(currency ? { currency } : {}) }] : []);
/** Keywords, product groups and other targeting can bid for themselves. One amount per kind keeps the preview readable, and the caps need only the highest. */
function highestBids(operations: Operation[], currency?: string) {
  const highest = new Map<string, number>();
  for (const { create = {} } of operations.flatMap(operation => Object.values(operation))) {
    const what = `highest bid for ${create.keyword ? 'keywords' : create.listingGroup ? 'product groups' : 'other targeting'}`;
    highest.set(what, Math.max(highest.get(what) ?? 0, Number(create.cpcBidMicros ?? create.cpmBidMicros ?? 0)));
  }
  return [...highest].flatMap(([label, micros]) => micros > 0 ? [{ kind: 'bid' as const, label, micros, ...(currency ? { currency } : {}) }] : []);
}
/** Google reads and writes dates as local time of the account. */
const local = (time: string | number, timeZone: unknown) => new Intl.DateTimeFormat('sv-SE', { timeZone: String(timeZone), dateStyle: 'short', timeStyle: 'medium' }).format(new Date(time));
const NAME_LENGTH = 256;

/**
 * Fields and what may be read together: Google Ads API v25 field reference and its REST discovery document. Creation, temporary names,
 * goals and languages: the guides "Create campaigns", "Best practices", "Campaign goals" and "Targeting criteria". Read on 2026-12-26.
 */
export function googleCopies(client: GoogleAdsRestClient): (accountId: string) => CopyTarget {
  return accountId => new GoogleCopies(client, normalizeCustomerId(accountId));
}

class GoogleCopies implements CopyTarget {
  readonly platform = 'Google Ads';
  readonly labels = { campaign: 'campaign', ad_group: 'ad group', ad: 'ad' };
  /** The core reads the object to copy first, and its new parent afterwards. */
  private parentNext = false;
  /** Kept out of the settings: a campaign that somebody else adds must not end an approval. */
  private campaignNames = new Set<string>();

  constructor(private readonly client: GoogleAdsRestClient, private readonly account: string) {}

  private name(service: string, id: string | number) { return `customers/${this.account}/${service}/${id}`; }

  private async rows(resource: string, fields: string[], where: string, limit = MAX_ROWS): Promise<Row[]> {
    const rows = await this.client.search(this.account, `SELECT ${fields.join(', ')} FROM ${resource} WHERE ${where} LIMIT ${limit}`, { maxRows: limit, includeDrafts: true });
    if (limit === MAX_ROWS && rows.length >= limit) invalid(TOO_MANY);
    return rows;
  }

  async read(level: CopyLevel, id: string, parents: { campaignId?: string; adGroupId?: string }): Promise<CopySource> {
    const root = !this.parentNext; this.parentNext = false;
    for (const value of [id, parents.campaignId, parents.adGroupId]) if (value !== undefined && !/^\d{1,20}$/.test(value)) invalid('Google Ads IDs are numbers.');
    if (level === 'campaign') return this.campaign(id, root);
    const [source] = level === 'ad_group' ? await this.adGroups(`ad_group.id = ${id}`, 2) : await this.ads(`ad_group_ad.ad.id = ${id}${parents.adGroupId ? ` AND ad_group.id = ${parents.adGroupId}` : ''}`, 2);
    if (!source || source.id !== id) return invalid(`This ${this.labels[level]} was not found in the account, or it was removed.`);
    if (source.unsupported) invalid(source.unsupported);
    if (root && level === 'ad' && !NAMED_ADS.includes(String(source.settings.type))) (source.notices ??= []).push('Google keeps no name for ads of this type, so the new name is not saved.');
    this.parentNext = root;
    return source;
  }

  async children(level: Child, source: CopySource, limit: number) {
    if (level === 'campaign') return (await this.adGroups(`campaign.id = ${source.id}`, limit)).map(child => ({ level: 'ad_group' as const, source: child }));
    // Without a limit: ads that Google no longer creates must not push out the ones to copy.
    const ads = await this.ads(`ad_group.id = ${source.id}`), old = ads.filter(ad => ad.unsupported);
    // The core shows the notices of an object after it has read what is inside.
    if (old.length) (source.notices ??= []).push(`${old.length} ad${old.length === 1 ? '' : 's'} in "${source.name}" ${old.length === 1 ? 'is' : 'are'} left out, because Google no longer creates ads of this type.`);
    return ads.filter(ad => !ad.unsupported).map(child => ({ level: 'ad' as const, source: child }));
  }

  private async campaign(id: string, root: boolean): Promise<CopySource> {
    const [row] = await this.rows('campaign', [
      ...[...CAMPAIGN_FACTS, ...CAMPAIGN_FIELDS, ...BIDDING_FIELDS].map(field => `campaign.${field}`), 'campaign.manual_cpm', ...['name', 'amount_micros', 'total_amount_micros', 'period', 'type', 'delivery_method', 'explicitly_shared'].map(field => `campaign_budget.${field}`),
      'customer.currency_code', 'customer.time_zone',
    ], `campaign.id = ${id}`, 1);
    const campaign = object(row?.campaign), budget = object(row?.campaignBudget), { currencyCode: currency, timeZone = 'UTC' } = object(row?.customer) as { currencyCode?: string; timeZone?: string };
    if (campaign.id !== id || !['ENABLED', 'PAUSED'].includes(String(campaign.status))) invalid('This campaign was not found in the account, or it was removed.');
    this.supported(campaign);
    const channel = String(campaign.advertisingChannelType), type = String(campaign.biddingStrategyType), portfolio = campaign.biddingStrategy, notices: string[] = [];
    const settings: Row = { channel, biddingType: type, timeZone, campaign: pick(campaign, CAMPAIGN_FIELDS) }, copied = settings.campaign as Row;
    if (root) {
      if (['DRAFT', 'EXPERIMENT'].includes(String(campaign.experimentType))) invalid('This campaign belongs to an experiment. Copy the campaign that the experiment is based on.');
      if (!copied.containsEuPoliticalAdvertising) invalid('Google asks every new campaign whether it has political ads for the EU, and this campaign has no answer yet. Answer it in the settings of the campaign in Google Ads, then copy it.');
      if (!portfolio && !BIDDING[type]) invalid(`Google does not let Adport create campaigns with the bid strategy ${type}.`);
    }
    if (copied.adServingOptimizationStatus === 'UNAVAILABLE') delete copied.adServingOptimizationStatus;
    if (copied.paymentMode === 'CLICKS') delete copied.paymentMode;
    const shopping = object(copied.shoppingSetting);
    if (shopping.useVehicleInventory) notices.push('Google no longer takes the vehicle inventory setting of Shopping campaigns, so the copy does not have it.');
    delete shopping.useVehicleInventory;
    if (Object.keys(shopping).length === 0) delete copied.shoppingSetting;
    if (portfolio) { copied.biddingStrategy = portfolio; notices.push('The copy uses the same shared bid strategy as the original.'); }
    else if (BIDDING[type]) copied[BIDDING[type]] = { ...object(chosen(campaign[BIDDING[type]])) };
    const bidding = object(copied[BIDDING[type]!]);
    if (type === 'ENHANCED_CPC' || bidding.enhancedCpcEnabled) notices.push('Google no longer offers Enhanced CPC. The copy uses manual bids.');
    if (positive(bidding.targetSpendMicros)) notices.push('Google no longer takes a spend target for Maximize clicks. The copy uses its budget.');
    if (positive(bidding.targetRoasTolerancePercentMillis) && type === 'TARGET_ROAS') notices.push('The tolerance of the target ROAS is not copied.');
    if (type === 'TARGET_ROAS') delete bidding.targetRoasTolerancePercentMillis;
    delete bidding.enhancedCpcEnabled; delete bidding.targetSpendMicros;
    if (object(campaign.hotelSetting).hotelCenterId || object(campaign.travelCampaignSettings).travelAccountId) notices.push('The hotel or travel feed of this campaign is not copied.');

    const total = budget.period === 'CUSTOM_PERIOD', amount = Number(total ? budget.totalAmountMicros : budget.amountMicros), shared = budget.explicitlyShared === true;
    if (!shared && !(amount > 0)) throw new AdportError('PROVIDER_ERROR', 'Google did not return the budget of this campaign.');
    if (shared) { settings.sharedBudget = campaign.campaignBudget; notices.push(`The copy uses the shared budget "${String(budget.name ?? '')}" together with the original.`); }
    else settings.budget = object(chosen({ deliveryMethod: budget.deliveryMethod, ...(total ? { period: budget.period, totalAmountMicros: budget.totalAmountMicros } : { amountMicros: budget.amountMicros }), ...(budget.type === 'STANDARD' ? {} : { type: budget.type }) }));

    const event = (resource: string) => root ? this.rows(resource, [`${resource}.name`], `${resource}.scope = 'CAMPAIGN' AND ${resource}.status = 'ENABLED' AND ${resource}.campaigns CONTAINS ANY ('${this.name('campaigns', id)}') AND ${resource}.end_date_time > '${local(Date.now(), timeZone)}' ORDER BY ${resource}.name`) : [];
    const [criteria, parts, goals, valueRules, customerGoals, seasons, exclusions, others] = await Promise.all([
      this.criteria('campaign', [id], channel, type), this.parts('campaign', [id]), this.goals(id),
      this.rows('conversion_value_rule_set', ['conversion_value_rule_set.resource_name'], `conversion_value_rule_set.campaign = '${this.name('campaigns', id)}' AND conversion_value_rule_set.status != 'REMOVED'`),
      this.rows('campaign_goal_config', ['campaign_goal_config.resource_name'], `campaign_goal_config.campaign = '${this.name('campaigns', id)}'`),
      event('bidding_seasonality_adjustment'), event('bidding_data_exclusion'),
      root ? this.rows('campaign', ['campaign.name'], "campaign.status != 'REMOVED' AND campaign.experiment_type != 'DRAFT'") : [],
    ]);
    this.campaignNames = new Set(others.map(row => String(object(row.campaign).name)));
    for (const [label, key, found] of [['Seasonality adjustments', 'biddingSeasonalityAdjustment', seasons], ['Data exclusions', 'biddingDataExclusion', exclusions]] as const) if (found.length) notices.push(`${label} of "${String(campaign.name)}" do not cover the copy: ${found.map(row => String(object(row[key]).name)).join(', ')}.`);
    if (valueRules.length) notices.push('Conversion value rules of this campaign are not copied.');
    if (customerGoals.length) notices.push('Goals for new or returning customers are not copied.');
    notices.push(...criteria.get(id)?.notices ?? [], `Google counts the dates of a campaign in whole days (${timeZone}).`);
    const own = [...criteria.get(id)?.operations ?? [], ...parts.get(id) ?? [], ...labels('campaign', campaign.labels), ...goals];
    if (own.length + 2 > MAX_OPERATIONS) invalid(TOO_MANY);
    settings.parts = own;
    const at = (value: unknown) => new Date(fromLocalTime(String(value).replace(' ', 'T'), timeZone)).toISOString();
    return {
      id, name: String(campaign.name ?? id), active: campaign.status === 'ENABLED', settings, notices,
      budgets: [...(shared ? [] : [{ kind: total ? 'total' as const : 'daily' as const, micros: amount, ...(currency ? { currency } : {}) }]), ...bids(bidding, currency)],
      // Google writes "no end date" as a day in 2037.
      schedule: { ...(campaign.startDateTime ? { start: at(campaign.startDateTime) } : {}), end: campaign.endDateTime && !String(campaign.endDateTime).startsWith('2037-12-30') ? at(campaign.endDateTime) : null },
    };
  }

  private async adGroups(where: string, limit: number): Promise<Array<CopySource & { unsupported?: string }>> {
    const found = await this.rows('ad_group', [
      ...['id', 'name', 'status', 'labels', ...AD_GROUP_FIELDS].map(field => `ad_group.${field}`), 'campaign.id', 'campaign.status', 'campaign.advertising_channel_type', 'campaign.advertising_channel_sub_type', 'campaign.bidding_strategy_type', 'customer.currency_code',
    ], `${where} AND ad_group.status != 'REMOVED' AND campaign.status != 'REMOVED' ORDER BY ad_group.id`, limit);
    if (!found.length) return [];
    const campaign = object(found[0]!.campaign), channel = String(campaign.advertisingChannelType), bidding = String(campaign.biddingStrategyType), currency = object(found[0]!.customer).currencyCode as string | undefined;
    this.supported(campaign);
    const ids = found.map(row => String(object(row.adGroup).id)), inGroups = `ad_group.id IN (${list(ids)})`;
    const [criteria, parts, parameters, customizers] = await Promise.all([
      this.criteria('ad_group', ids, channel, bidding), this.parts('ad_group', ids),
      this.rows('ad_parameter', ['ad_group.id', 'ad_parameter.resource_name'], inGroups), this.rows('ad_group_criterion_customizer', ['ad_group.id', 'ad_group_criterion_customizer.resource_name'], `${inGroups} AND ad_group_criterion_customizer.status = 'ENABLED'`),
    ]);
    const owners = new Set([...parameters, ...customizers].map(row => String(object(row.adGroup).id)));
    return found.map(row => {
      const adGroup = object(row.adGroup), id = String(adGroup.id), name = String(adGroup.name ?? id), copied = pick(adGroup, AD_GROUP_FIELDS), own = criteria.get(id);
      // Google fills in bids that the campaign does not use, and refuses some of them.
      for (const key of ['cpcBidMicros', 'cpmBidMicros', 'percentCpcBidMicros', 'targetCpaMicros', 'targetRoas']) if (!positive(copied[key]) || (key === 'cpmBidMicros') !== (bidding === 'MANUAL_CPM') && key.endsWith('BidMicros')) delete copied[key];
      if (channel !== 'DISPLAY') delete copied.optimizedTargetingEnabled;
      const operations = [...own?.operations ?? [], ...parts.get(id) ?? [], ...labels('ad_group', adGroup.labels)];
      if (operations.length + 1 > MAX_OPERATIONS) invalid(TOO_MANY);
      return {
        id, name, active: adGroup.status === 'ENABLED', parentId: String(object(row.campaign).id), settings: { channel, biddingType: bidding, adGroup: copied, parts: operations },
        budgets: [...bids(copied, currency), ...highestBids(own?.operations ?? [], currency)],
        notices: [...own?.notices ?? [], ...(owners.has(id) ? ['Text that replaces parts of an ad for single keywords is not copied.'] : [])],
      };
    });
  }

  private async ads(where: string, limit?: number): Promise<Array<CopySource & { unsupported?: string }>> {
    const found = await this.rows('ad_group_ad', [
      ...['status', 'labels', 'start_date_time', 'end_date_time', 'ad_group_ad_asset_automation_settings', 'ad.id', 'ad.name', 'ad.type', 'ad.display_url', ...AD_FIELDS.map(field => `ad.${field}`), ...adContentFields].map(field => `ad_group_ad.${field}`),
      'ad_group.id', 'ad_group.type', 'campaign.id', 'campaign.advertising_channel_type', 'campaign.advertising_channel_sub_type', 'customer.time_zone',
    ], `${where} AND ad_group_ad.status != 'REMOVED' AND ad_group.status != 'REMOVED' AND campaign.status != 'REMOVED' ORDER BY ad_group_ad.ad.id`, limit);
    return found.map(row => {
      this.supported(object(row.campaign));
      const groupAd = object(row.adGroupAd), ad = object(groupAd.ad), id = String(ad.id), type = String(ad.type), content = AD_CONTENT[type], zone = String(object(row.customer).timeZone ?? 'UTC');
      const texts = object(ad.responsiveSearchAd).headlines ?? object(ad.responsiveDisplayAd).headlines, text = Array.isArray(texts) ? object(texts[0]).text : undefined, at = (value: unknown) => new Date(fromLocalTime(String(value).replace(' ', 'T'), zone)).toISOString();
      return {
        id, name: String(ad.name || text || `Ad ${id}`), active: groupAd.status === 'ENABLED', parentId: String(object(row.adGroup).id),
        ...(content ? {} : { unsupported: `Google no longer creates ads of the type ${type}. Create a new ad in its place.` }),
        ...(groupAd.startDateTime || groupAd.endDateTime ? { schedule: { ...(groupAd.startDateTime ? { start: at(groupAd.startDateTime) } : {}), end: groupAd.endDateTime ? at(groupAd.endDateTime) : null } } : {}),
        settings: {
          type, adGroupType: object(row.adGroup).type, timeZone: zone, ...pick(groupAd, ['ad_group_ad_asset_automation_settings']),
          ad: { ...pick(ad, AD_FIELDS), ...(NAMED_ADS.includes(type) ? pick(ad, ['display_url']) : {}), ...(content ? { [content.key]: type === 'IMAGE_AD' ? { adIdToCopyImageFrom: id } : object(chosen(ad[content.key])) } : {}) },
        },
        notices: Array.isArray(groupAd.labels) && groupAd.labels.length ? ['Labels on ads are not copied.'] : [],
      };
    });
  }

  /** Performance Max, Demand Gen, Video, App and other types have parts that an ad group copy would lose. */
  private supported(campaign: Row): void {
    const type = String(campaign.advertisingChannelType), subType = chosen(campaign.advertisingChannelSubType);
    if (!CHANNELS[type] || subType) invalid(`Adport copies Search, Display and standard Shopping campaigns on Google. This one is of the type ${String(subType ?? type).toLowerCase().replaceAll('_', ' ')}. Copy it in Google Ads.`);
  }

  private async criteria(level: Child, ids: string[], channel: string, bidding: string): Promise<Map<string, { operations: Operation[]; notices: string[] }>> {
    const { resource, fields, where } = CRITERIA[level], key = camel(resource), rows = await this.rows(resource, [`${level}.id`, ...fields.map(field => `${resource}.${field}`)], `${level}.id IN (${list(ids)}) AND ${where} ORDER BY ${resource}.criterion_id`);
    const grouped = new Map(ids.map(id => [id, { operations: [] as Operation[], notices: new Set<string>(), tree: [] as Row[] }]));
    for (const row of rows) {
      const criterion = object(row[key]), into = grouped.get(String(object(row[camel(level)]).id));
      if (!into) throw new AdportError('PROVIDER_ERROR', 'Google returned targeting of another object.');
      const type = String(criterion.type), { resourceName, criterionId: _id, type: _type, status, negative, bidModifier, labels: tags, listingGroup, ...rest } = criterion;
      if (Array.isArray(tags) && tags.length) into.notices.add('Labels on keywords are not copied.');
      if (type === 'LANGUAGE' && channel === 'SEARCH') { into.notices.add('Google Search no longer takes languages for a campaign. It matches people by the language of the ads.'); continue; }
      const bid = negative || bidModifier === undefined || bidModifier === 1 ? {} : { bidModifier };
      // Every campaign has all devices, so only a changed bid is a setting.
      if (type === 'DEVICE' && !('bidModifier' in bid)) continue;
      const info = object(chosen(rest)), kept = { ...(level === 'ad_group' || status === 'PAUSED' ? { status } : {}), ...(negative ? { negative: true } : {}), ...bid, ...info };
      for (const name of ['cpcBidMicros', 'cpmBidMicros', 'percentCpcBidMicros'] as const) if (name in kept && (negative || !positive(info[name]) || (name === 'cpmBidMicros') !== (bidding === 'MANUAL_CPM'))) delete (kept as Row)[name];
      if (listingGroup) { into.tree.push({ ...kept, resourceName, listingGroup }); continue; }
      if (!Object.values(info).some(value => value !== null && typeof value === 'object' && !Array.isArray(value))) { into.notices.add(`Targeting of the type ${type.toLowerCase().replaceAll('_', ' ')} is not copied.`); continue; }
      into.operations.push({ [`${key}Operation`]: { create: kept } });
    }
    return new Map([...grouped].map(([id, { operations, notices, tree }]) => [id, { operations: [...operations, ...listingTree(tree).map(create => ({ [`${key}Operation`]: { create } }))], notices: [...notices] }]));
  }

  private async parts(level: Child, ids: string[]): Promise<Map<string, Operation[]>> {
    const found = await Promise.all(PARTS[level].map(async ({ resource, fields, where }) => {
      const key = camel(resource), rows = await this.rows(resource, [`${level}.id`, `${resource}.resource_name`, ...fields.map(field => `${resource}.${field}`)], `${level}.id IN (${list(ids)})${where ? ` AND ${where}` : ''}`);
      return rows.map(row => ({ id: String(object(row[camel(level)]).id), key, value: object(row[key]) })).filter(({ value }) => value.bidModifierSource !== 'CAMPAIGN').sort((a, b) => String(a.value.resourceName).localeCompare(String(b.value.resourceName)))
        .map(({ id, value: { bidModifierSource: _source, resourceName: _name, ...value } }) => ({ id, operation: { [`${key}Operation`]: { create: object(chosen(value)) } } as Operation }));
    }));
    return new Map(ids.map(id => [id, found.flat().filter(item => item.id === id).map(item => item.operation)]));
  }

  /** Google creates the goals together with the campaign, so its own choices are updates. */
  private async goals(id: string): Promise<Operation[]> {
    const [config] = await this.rows('conversion_goal_campaign_config', ['conversion_goal_campaign_config.goal_config_level', 'conversion_goal_campaign_config.custom_conversion_goal'], `campaign.id = ${id}`, 1), { goalConfigLevel, customConversionGoal } = object(config?.conversionGoalCampaignConfig);
    if (goalConfigLevel !== 'CAMPAIGN') return [];
    const goals = (await this.rows('campaign_conversion_goal', ['campaign_conversion_goal.category', 'campaign_conversion_goal.origin', 'campaign_conversion_goal.biddable'], `campaign.id = ${id}`)).map(row => object(row.campaignConversionGoal));
    return [
      ...goals.map(goal => ({ campaignConversionGoalOperation: { update: { resourceName: `${String(goal.category)}~${String(goal.origin)}`, biddable: goal.biddable === true }, updateMask: 'biddable' } })).sort((a, b) => a.campaignConversionGoalOperation.update.resourceName.localeCompare(b.campaignConversionGoalOperation.update.resourceName)),
      ...(customConversionGoal ? [{ conversionGoalCampaignConfigOperation: { update: { resourceName: '', customConversionGoal }, updateMask: 'custom_conversion_goal' } }] : []),
    ];
  }

  fits(level: 'ad_group' | 'ad', { settings }: CopySource, { name, settings: above }: CopySource): string[] {
    if (level === 'ad') {
      if (settings.adGroupType !== object(above.adGroup).type) invalid(`This ad does not fit into "${name}", which is an ad group of another type.`);
      return [];
    }
    if (settings.channel !== above.channel) invalid(`This is an ad group of a ${CHANNELS[String(settings.channel)]} campaign, and "${name}" is a ${CHANNELS[String(above.channel)]} campaign.`);
    if (object(settings.adGroup).type === 'SEARCH_DYNAMIC_ADS' && !object(above.campaign).dynamicSearchAdsSetting) invalid(`"${name}" has no website for Dynamic Search Ads.`);
    return settings.biddingType === above.biddingType ? [] : [`"${name}" uses another bid strategy. Google ignores or refuses bids that do not fit it.`];
  }

  check(level: CopyLevel, { settings }: CopySource, { name, end }: Omit<CopyInto, 'parentId'>): void {
    if (level !== 'ad' && [...name].length > NAME_LENGTH) invalid(`Google takes up to ${NAME_LENGTH} characters for the name of a campaign or ad group.`);
    if (level !== 'campaign') return;
    if (this.campaignNames.has(name)) invalid(`The account already has a campaign named "${name}". Choose another name.`);
    if (object(settings.budget).period === 'CUSTOM_PERIOD' && !end) invalid('This campaign has a total budget, so Google needs an end date. Pass end_time.');
  }

  async create(level: CopyLevel, { settings }: CopySource, into: CopyInto): Promise<string> {
    const status = into.active ? 'ENABLED' : 'PAUSED', at = (value: string | null | undefined, clock?: string) => value ? local(value, settings.timeZone).slice(0, clock ? 10 : 19) + (clock ? ` ${clock}` : '') : undefined;
    if (level === 'ad') {
      const { ad, adGroupAdAssetAutomationSettings: automation, type } = settings, start = at(into.start), end = at(into.end);
      return this.mutate('adGroupAd', [{ adGroupAdOperation: { create: {
        adGroup: this.name('adGroups', into.parentId!), status, ...(start ? { startDateTime: start } : {}), ...(end ? { endDateTime: end } : {}), ...(automation ? { adGroupAdAssetAutomationSettings: automation } : {}),
        ad: { ...(NAMED_ADS.includes(String(type)) ? { name: into.name } : {}), ...object(ad) },
      } } }]);
    }
    const parts = settings.parts as Operation[], service = level === 'campaign' ? 'campaigns' : 'adGroups', resourceName = this.name(service, -1);
    const below = parts.map(part => Object.fromEntries(Object.entries(part).map(([operation, { create, update, updateMask }]) => {
      if (update) return [operation, { update: { ...update, resourceName: operation === 'campaignConversionGoalOperation' ? this.name('campaignConversionGoals', `-1~${String(update.resourceName)}`) : this.name('conversionGoalCampaignConfigs', -1) }, updateMask }];
      return [operation, { create: { [camel(level)]: resourceName, ...create, ...(create?.listingGroup ? this.listing(create) : {}) } }];
    })));
    if (level === 'ad_group') return this.mutate('adGroup', [{ adGroupOperation: { create: { resourceName, name: into.name, campaign: this.name('campaigns', into.parentId!), status, ...object(settings.adGroup) } } }, ...below]);
    const start = at(into.start, '00:00:00'), end = at(into.end, '23:59:59'), budget = this.name('campaignBudgets', -2);
    return this.mutate('campaign', [
      ...(settings.budget ? [{ campaignBudgetOperation: { create: { resourceName: budget, name: `Budget for ${[...into.name].slice(0, 50).join('')} (${Date.now()})`, explicitlyShared: false, ...object(settings.budget) } } }] : []),
      { campaignOperation: { create: { resourceName, name: into.name, status, campaignBudget: settings.sharedBudget ?? budget, ...object(settings.campaign), ...(start ? { startDateTime: start } : {}), ...(end ? { endDateTime: end } : {}) } } }, ...below,
    ]);
  }

  /** Parents of product groups point to each other by the temporary names of this request. */
  private listing(create: Row): Row {
    const { parentAdGroupCriterion: parent, ...group } = object(create.listingGroup), temporary = (index: unknown) => this.name('adGroupCriteria', `-1~${-10 - Number(index)}`);
    return { resourceName: temporary(create.resourceName), listingGroup: { ...group, ...(parent === undefined ? {} : { parentAdGroupCriterion: temporary(parent) }) } };
  }

  private async mutate(kind: 'campaign' | 'adGroup' | 'adGroupAd', operations: Row[]): Promise<string> {
    const { mutateOperationResponses: results = [] } = await this.client.googleAdsMutate(this.account, operations, { validateOnly: false }), created = results.map(result => result[`${kind}Result`]?.resourceName).find(Boolean);
    if (!created || !/\/[\d~]+$/.test(created)) throw new AdportError('PROVIDER_ERROR', 'Google took the copy, but did not return its ID. Look for it in Google Ads before you try again.');
    return last(created);
  }
}

const labels = (level: Child, names: unknown): Operation[] => (Array.isArray(names) ? names as string[] : []).map(label => ({ [`${camel(level)}LabelOperation`]: { create: { label } } }));

/** Product groups with parents first. Names become positions. An empty value means "everything else", so nothing is left out here. */
function listingTree(rows: Row[]): Row[] {
  const ordered: Row[] = [], position = new Map<unknown, number>(), waiting = new Map<unknown, Row[]>();
  for (const row of rows) { const parent = object(row.listingGroup).parentAdGroupCriterion; waiting.set(parent, [...waiting.get(parent) ?? [], row]); }
  const visit = (parent: unknown) => { for (const row of waiting.get(parent) ?? []) {
    const { resourceName, listingGroup, ...rest } = row, index = ordered.length; position.set(resourceName, index);
    ordered.push({ ...rest, resourceName: index, listingGroup: { ...object(listingGroup), ...(parent === undefined ? {} : { parentAdGroupCriterion: position.get(parent) }) } }); visit(resourceName);
  } };
  visit(undefined);
  if (ordered.length !== rows.length) throw new AdportError('PROVIDER_ERROR', 'Google did not return all product groups of this ad group.');
  return ordered;
}
