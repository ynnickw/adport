import { randomBytes } from 'node:crypto';
import { AdportError, type WriteResult } from '@adport/core';
import type { z } from 'zod';
import type { TikTokClient } from './client.js';
import type { creativePayload, groupPayload } from './creative-tools.js';

// Upgraded Smart+ endpoints, checked against TikTok's v1.3 reference on 2026-12-23.
// From January 1, 2027 TikTok accepts new sales, app and lead campaigns, and new ad groups and ads in them, only here.

type Row = Record<string, unknown>;
type Entity = 'campaign' | 'adgroup' | 'ad';
type GroupPayload = z.infer<typeof groupPayload>;
export type CreativePayload = z.infer<typeof creativePayload>;

const SMART_PLUS_OBJECTIVES = ['APP_PROMOTION', 'WEB_CONVERSIONS', 'LEAD_GENERATION'];
const DYNAMIC_DAILY = 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET';
/** Targeting that TikTok reads in automatic mode: as fixed limits, and as suggestions. It ignores every other setting without an error. */
const AUTOMATIC_LIMITS = ['location_ids', 'languages', 'operating_systems', 'excluded_audience_ids'];
export const AUTOMATIC_SUGGESTIONS = ['age_groups', 'gender', 'audience_ids', 'interest_category_ids', 'interest_keyword_ids', 'purchase_intention_keyword_ids', 'actions'];
/** Settings that the v1.3 reference lists only for manual targeting, read 2026-12-28. */
const MANUAL_ONLY = ['smart_interest_behavior_enabled', 'smart_audience_enabled', 'spending_power', 'household_income', 'min_android_version', 'min_ios_version', 'device_model_ids', 'network_types', 'carrier_ids', 'isp_ids', 'device_price_ranges', 'saved_audience_id',
  'app_install_status', 'shopping_ads_retargeting_type', 'shopping_ads_retargeting_actions_days', 'shopping_ads_retargeting_custom_audience_relation', 'included_custom_actions', 'excluded_custom_actions'];

const invalid = (message: string) => new AdportError('INVALID_INPUT', `tiktok: ${message}`);
export const filled = (value: unknown) => value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && !value.length);

export const isSmartPlus = (row: Row): boolean => String(row.campaign_automation_type ?? '').startsWith('UPGRADED_SMART_PLUS');
export const usesSmartPlus = (objective: string): boolean => SMART_PLUS_OBJECTIVES.includes(objective);
/** TikTok's idempotency key: the text of a 64-bit integer. */
export const newRequestId = (): string => (randomBytes(8).readBigUInt64BE() >> 1n).toString();

/** Said before new ad groups and ads in a manual campaign that TikTok is closing. Search campaigns stay open. */
export function closingCampaignNotice(campaign: Row): string[] {
  if (isSmartPlus(campaign) || campaign.is_search_campaign === true || ![...SMART_PLUS_OBJECTIVES, 'PRODUCT_SALES'].includes(String(campaign.objective_type))) return [];
  return ['! TikTok accepts no new ad groups or ads in this manual campaign from January 1, 2027. Create a new campaign with tiktok_create_campaign to keep adding them.'];
}

/** Refuse targeting that Upgraded Smart+ does not support or would ignore without saying so. */
function checkTargeting(targeting: Row, mode: string): void {
  if (filled(targeting.zipcode_ids)) throw invalid('Upgraded Smart+ cannot target postal codes; use location_ids');
  if (mode !== 'AUTOMATIC') return;
  const ignored = Object.keys(targeting).filter(key => key !== 'dayparting' && ![...AUTOMATIC_LIMITS, ...AUTOMATIC_SUGGESTIONS].includes(key));
  if (ignored.length) throw invalid(`TikTok ignores ${ignored.join(', ')} with automatic targeting; leave ${ignored.length > 1 ? 'them' : 'it'} out or use targeting_optimization_mode MANUAL`);
}

const suggests = (targeting: Row): boolean => AUTOMATIC_SUGGESTIONS.some(key => filled(targeting[key]));

function targetingBody(targeting: Row, mode: string, suggestions: boolean): Row {
  const { dayparting, ...spec } = targeting;
  return { targeting_optimization_mode: mode, ...(mode === 'AUTOMATIC' ? { suggestion_audience_enabled: suggestions } : {}), targeting_spec: spec, ...(dayparting === undefined ? {} : { dayparting }) };
}

export function groupBody(value: GroupPayload, campaign: Row, coercions: string[]): Row {
  const { targeting, targeting_optimization_mode: mode = 'MANUAL', pacing, budget, budget_mode, ...fields } = value;
  const shared = campaign.budget_optimize_on === true;
  if (shared && (budget !== undefined || budget_mode)) throw invalid('this campaign shares its budget across ad groups; leave out budget and budget_mode');
  if (!shared && (budget === undefined || !budget_mode)) throw invalid('budget and budget_mode are required, because this campaign does not share its budget across ad groups');
  if (fields.schedule_type === 'SCHEDULE_FROM_NOW' && (shared ? campaign.budget_mode : budget_mode) !== DYNAMIC_DAILY) {
    throw invalid(`Upgraded Smart+ needs an end date here: use SCHEDULE_START_END with schedule_end_time. Only a dynamic daily budget (${DYNAMIC_DAILY}) can run without one`);
  }
  if (!targeting.location_ids?.length) throw invalid('Upgraded Smart+ needs targeting.location_ids');
  checkTargeting(targeting, mode);
  if (pacing) coercions.push('pacing left out: Upgraded Smart+ has no pacing setting');
  return { ...fields, ...(shared ? {} : { budget, budget_mode }), ...targetingBody(targeting, mode, suggests(targeting)) };
}

/** The current targeting with the supplied settings replaced. TikTok does not say whether it merges targeting_spec, so all of it is sent. */
export async function targetingUpdate(client: TikTokClient, account: string, group: string, change: Row, requestedMode?: string): Promise<{ body: Row; changes: string[] }> {
  const data = await client.get<{ list?: Row[] }>('smart_plus/adgroup/get', { advertiser_id: account, filtering: { adgroup_ids: [group] } });
  const current = data.list?.find(row => String(row.adgroup_id) === group);
  if (!current?.targeting_spec || typeof current.targeting_spec !== 'object') throw new AdportError('PROVIDER_ERROR', 'tiktok: current targeting is unavailable; cannot change it safely');
  const before = String(current.targeting_optimization_mode ?? 'AUTOMATIC'), mode = requestedMode ?? before;
  checkTargeting(change, mode);
  if ('location_ids' in change && !filled(change.location_ids)) throw invalid('Upgraded Smart+ needs targeting.location_ids');
  const toAutomatic = mode === 'AUTOMATIC' && mode !== before, dropped = (key: string) => toAutomatic && MANUAL_ONLY.includes(key);
  const active = Object.entries(current.targeting_spec).filter(([, value]) => filled(value)), kept = Object.fromEntries(active.filter(([key]) => !dropped(key)));
  // These values limit nothing, so losing them changes nothing.
  const limits = ([, value]: [string, unknown]) => ![false, 'ALL', 'NONE', 'OFF', 'GENDER_UNLIMITED'].includes(value as string | boolean);
  // In automatic mode TikTok returns ages and genders even when suggestions are off, so the current switch decides.
  const suggestions = suggests(change) || (mode === before ? current.suggestion_audience_enabled === true : suggests(kept));
  const text = (value: unknown) => filled(value) ? JSON.stringify(value) : 'not set';
  const suggested = toAutomatic ? Object.entries({ ...kept, ...change }).filter(entry => AUTOMATIC_SUGGESTIONS.includes(entry[0]) && filled(entry[1]) && limits(entry)).map(([key]) => key) : [];
  return {
    body: targetingBody({ ...kept, ...change }, mode, suggestions),
    changes: [...(mode === before ? [] : [`~ ad group ${group} targeting_optimization_mode ${before} → ${mode}`]), ...Object.entries(change).map(([key, value]) => `~ ad group ${group} ${key} ${text(key === 'dayparting' ? current.dayparting : kept[key])} → ${text(value)}`),
      ...active.filter(entry => dropped(entry[0]) && limits(entry)).map(([key, value]) => `- ad group ${group} ${key} ${text(value)} is removed: TikTok ignores it with automatic targeting`),
      ...(suggested.length ? [`! With automatic targeting, TikTok treats ${suggested.join(', ')} only as suggestions. Ads can also reach other people.`] : [])],
  };
}

export const usesTikTokProfile = (creative: { identity_type?: unknown }): boolean => ['TT_USER', 'BC_AUTH_TT', 'AUTH_CODE'].includes(String(creative.identity_type));

/** Ads from a TikTok profile and lead ads take only a dynamic call to action, a portfolio of texts that TikTok chooses from per viewer. */
export const needsCallToActionPortfolio = (creative: CreativePayload, objective: unknown): boolean => usesTikTokProfile(creative) || objective === 'LEAD_GENERATION' || !creative.call_to_action;

export interface CallToAction { asset_content: string; asset_ids: string[] }

export async function recommendedCallsToAction(client: TikTokClient, account: string, campaign: Row, group: Row): Promise<CallToAction[]> {
  const languages = group.languages as string[] | undefined;
  const data = await client.get<{ recommend_assets?: CallToAction[] }>('creative/cta/recommend', {
    advertiser_id: account, new_version: true, objective_type: campaign.objective_type, promotion_type: group.promotion_type,
    ...(group.optimization_goal ? { optimization_goal: group.optimization_goal } : {}), ...(group.app_id ? { app_id: group.app_id } : {}),
    ...(languages?.length === 1 ? { language: languages[0] } : {}),
  });
  if (!data.recommend_assets?.length) throw new AdportError('PROVIDER_ERROR', 'tiktok: TikTok returned no call to action for this ad group');
  return data.recommend_assets;
}

/** TikTok's texts differ slightly from its documented names: "Learn more " ends in a space, PREORDER_NOW is "Pre-order now" and DOWNLOAD_NOW is "Download". */
const callToActionKey = (text: string) => text.toLowerCase().replace(/[\s_-]/g, '').replace(/^downloadnow$/, 'download');

/** The recommended texts for one ad, or only the requested one. */
export function chooseCallsToAction(offered: CallToAction[], requested?: string): CallToAction[] {
  if (!requested) return offered;
  const chosen = offered.filter(item => callToActionKey(item.asset_content) === callToActionKey(requested));
  if (!chosen.length) throw invalid(`TikTok does not offer the call to action ${requested} for this ad; choose one of ${offered.map(item => `"${item.asset_content.trim()}"`).join(', ')}, or leave it out so that TikTok chooses per viewer`);
  return chosen;
}

export async function createCallToActionPortfolio(client: TikTokClient, account: string, content: CallToAction[]): Promise<string> {
  // Nothing shows a portfolio until an ad uses it, so it must not turn a refused ad into an unknown result.
  const data = await client.post<{ creative_portfolio_id?: string }>('creative/portfolio/create', { advertiser_id: account, creative_portfolio_type: 'CTA', portfolio_content: content.map(({ asset_content, asset_ids }) => ({ asset_content, asset_ids })) }, () => true);
  if (!data.creative_portfolio_id) throw new AdportError('PROVIDER_ERROR', 'tiktok: the call to action could not be created');
  return String(data.creative_portfolio_id);
}

export function adBody(creative: CreativePayload, group: Row): Row {
  const { ad_name, ad_format, ad_text, identity_type, identity_id, identity_authorized_bc_id, video_id, image_ids, music_id, tiktok_item_id, landing_page_url, page_id, product_set_id, operation_status } = creative;
  if (ad_format === 'SINGLE_IMAGE') throw invalid('Upgraded Smart+ has no single-image ads; use CAROUSEL_ADS with one image and a music_id from tiktok_music');
  if (tiktok_item_id && (ad_text || image_ids?.length || music_id)) throw invalid('an ad from a TikTok post keeps the text and media of the post; leave out ad_text, image_ids and music_id');
  if (product_set_id && !group.catalog_id) throw invalid('product_set_id needs an ad group with a catalog');
  const identity = { identity_type, identity_id, ...(identity_authorized_bc_id ? { identity_authorized_bc_id } : {}) }, profile = usesTikTokProfile(creative);
  const configuration = {
    ...(profile ? {} : identity),
    ...(group.catalog_id ? { product_specific_type: product_set_id ? 'PRODUCT_SET' : 'ALL', ...(product_set_id ? { product_set_id } : {}), catalog_creative_toggle: false } : {}),
  };
  return {
    adgroup_id: String(group.adgroup_id), ad_name, operation_status,
    creative_list: [{ creative_info: {
      ad_format, ...(profile ? identity : {}),
      ...(tiktok_item_id ? { tiktok_item_id } : { ...(video_id ? { video_info: { video_id } } : {}), image_info: (image_ids ?? []).map(web_uri => ({ web_uri })), ...(music_id ? { music_info: { music_id } } : {}) }),
    } }],
    ...(ad_text ? { ad_text_list: [{ ad_text }] } : {}),
    ...(landing_page_url ? { landing_page_url_list: [{ landing_page_url }] } : {}),
    ...(page_id ? { page_list: [{ page_id }] } : {}),
    ...(Object.keys(configuration).length ? { ad_configuration: configuration } : {}),
  };
}

export async function smartPlusAds(client: TikTokClient, account: string, ids: string[]): Promise<Row[]> {
  const rows: Row[] = [];
  for (let start = 0; start < ids.length; start += 100) {
    const data = await client.get<{ list?: Row[] }>('smart_plus/ad/get', { advertiser_id: account, filtering: { smart_plus_ad_ids: ids.slice(start, start + 100) }, page: 1, page_size: 100 });
    rows.push(...data.list ?? []);
  }
  return rows;
}

/**
 * Set the status of manual and Upgraded Smart+ items, which have separate endpoints.
 * Smart+ answers with success and lists the items it refused, so those are reported by ID.
 */
export async function updateStatus(client: TikTokClient, account: string, entity: Entity, rows: Row[], status: 'ENABLE' | 'DISABLE' | 'DELETE'): Promise<WriteResult> {
  const ids = (smart: boolean) => rows.filter(row => isSmartPlus(row) === smart).map(row => String(row[`${entity}_id`]));
  const manual = ids(false), smart = ids(true), key = entity === 'ad' ? 'smart_plus_ad' : entity;
  if (manual.length) await client.post(`${entity}/status/update`, { advertiser_id: account, [`${entity}_ids`]: manual, operation_status: status, ...(entity === 'adgroup' && status !== 'DELETE' ? { allow_partial_success: false } : {}) });
  let refused: Array<{ id: string; reason: string }> = [];
  if (smart.length) try {
    const data = await client.post<{ error_list?: Row[] }>(`smart_plus/${entity}/status/update`, { advertiser_id: account, [`${key}_ids`]: smart, operation_status: status }, data => (data.error_list?.length ?? 0) >= smart.length);
    refused = (data.error_list ?? []).map(error => ({ id: String(error[`${key}_id`]), reason: String(error.error_message ?? 'no reason given') }));
  } catch (error) {
    if (!manual.length) throw error;
    refused = smart.map(id => ({ id, reason: (error as Error).message }));
  }
  if (refused.length === rows.length) throw new AdportError('PROVIDER_ERROR', `TikTok changed nothing: ${[...new Set(refused.map(item => item.reason))].join('; ')}`);
  const changed = [...manual, ...smart].filter(id => !refused.some(item => item.id === id));
  return { applied: true, resourceIds: rows.map(row => String(row[`${entity}_id`])).filter(id => changed.includes(id)), ...(refused.length ? { details: { not_changed: refused }, warnings: [`TikTok did not confirm the change for ${refused.length} of ${rows.length} items. The reasons are listed under not_changed.`] } : {}) };
}
