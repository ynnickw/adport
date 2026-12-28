import { creativesOutput, defineTool, guardedWriteTool, mediaSourceFields, webUrl, type AnyToolDefinition } from '@adport/core';
import { z } from 'zod';
import type { SnapchatAdsProvider } from './provider.js';
import { snapchatId as id, snapchatMicros as micros, snapchatStatus as status } from './schemas.js';

const name = z.string().trim().min(1).max(375), strings = z.array(z.string().min(1)).max(500);
const https = z.string().url().max(2048).refine(value => webUrl(value, true), 'Use an HTTPS URL without embedded credentials');
const scalarOrArray = z.union([z.string().min(1), strings]), include = z.enum(['INCLUDE', 'EXCLUDE']);
const geo = z.object({ country_code: z.string().regex(/^[a-zA-Z]{2}$/), region_id: strings.optional(), metro: strings.optional(), postal_code: strings.optional(), operation: include.optional() }).strict();
export const targeting = z.object({
  geos: z.array(geo).min(1).max(500).optional(),
  demographics: z.array(z.object({ gender: scalarOrArray.optional(), languages: strings.optional(), age_groups: strings.optional(), min_age: z.string().regex(/^\d+$/).optional(), max_age: z.string().regex(/^\d+$/).optional(), operation: z.literal('INCLUDE').optional() }).strict()).max(500).optional(),
  devices: z.array(z.object({ os_type: scalarOrArray.optional(), os_version_min: z.string().optional(), os_version_max: z.string().optional(), connection_type: scalarOrArray.optional(), carrier: scalarOrArray.optional(), marketing_name: scalarOrArray.optional() }).strict()).max(500).optional(),
  interests: z.array(z.object({ category_id: scalarOrArray, operation: include.optional() }).strict()).max(500).optional(),
  segments: z.array(z.object({ segment_id: scalarOrArray, operation: include.optional() }).strict()).max(500).optional(),
  regulated_content: z.boolean().optional(),
  auto_expansion_options: z.object({ interest_expansion_option: z.object({ enabled: z.boolean() }).strict().optional(), custom_audience_expansion_option: z.object({ enabled: z.boolean() }).strict().optional() }).strict().optional(),
}).strict();
const placement = z.object({ config: z.enum(['AUTOMATIC', 'CUSTOM']), platforms: strings.optional(), snapchat_positions: strings.optional() }).strict();
export const bidStrategy = z.enum(['AUTO_BID', 'LOWEST_COST_WITH_MAX_BID', 'TARGET_COST']);
const schedule = { start_time: z.iso.datetime({ offset: true }).optional(), end_time: z.iso.datetime({ offset: true }).optional() };
const groupFields = { name: name.optional(), ...schedule, placement_v2: placement.optional(), pacing_type: z.enum(['STANDARD', 'ACCELERATED']).optional(), brand_safety_config: z.object({ inventory_option: z.enum(['FULL_INVENTORY', 'LIMITED_INVENTORY']) }).strict().optional() };
export const createGroup = z.object({
  ...groupFields, name, campaign_id: id, targeting, placement_v2: placement.default({ config: 'AUTOMATIC' }), type: z.enum(['SNAP_ADS', 'LENS', 'FILTER']).default('SNAP_ADS'),
  optimization_goal: z.enum(['IMPRESSIONS', 'SWIPES', 'APP_INSTALLS', 'VIDEO_VIEWS', 'VIDEO_VIEWS_15_SEC', 'USES', 'STORY_OPENS', 'PIXEL_PAGE_VIEW', 'PIXEL_ADD_TO_CART', 'LANDING_PAGE_VIEW', 'LEAD_FORM_SUBMISSIONS', 'PIXEL_PURCHASE', 'PIXEL_SIGNUP', 'APP_ADD_TO_CART', 'APP_PURCHASE', 'APP_SIGNUP']),
  bid_strategy: bidStrategy, bid_micro: micros.positive().optional(), daily_budget_micro: micros.min(5_000_000).optional(), lifetime_budget_micro: micros.positive().optional(),
  pixel_id: id.optional(), event_sources: z.object({ MOBILE_APP: z.array(id).length(1) }).strict().optional(), status: status.default('PAUSED'),
}).refine(v => Boolean(v.daily_budget_micro) !== Boolean(v.lifetime_budget_micro), 'Provide exactly one daily or lifetime budget').refine(v => v.bid_strategy === 'AUTO_BID' || Boolean(v.bid_micro), 'This bid strategy requires bid_micro');
export const updateGroup = z.object({ ad_squad_id: id, ...groupFields }).refine(v => Object.keys(v).length > 1, 'Provide an ad-squad field');
const adFields = { name: name.optional(), ...schedule, third_party_paid_impression_tracking_urls: z.array(https).max(20).optional(), third_party_on_swipe_tracking_urls: z.array(https).max(20).optional() };
export const createAd = z.object({ ...adFields, name, ad_squad_id: id, creative_id: id, type: z.enum(['SNAP_AD', 'APP_INSTALL', 'REMOTE_WEBPAGE', 'DEEP_LINK', 'STORY', 'AD_TO_LENS', 'AD_TO_CALL', 'AD_TO_MESSAGE', 'LENS', 'LENS_WEB_VIEW', 'LENS_APP_INSTALL', 'LENS_DEEP_LINK', 'COLLECTION', 'LEAD_GENERATION', 'REMINDER']), status: status.default('PAUSED') });
export const updateAd = z.object({ ad_id: id, ...adFields }).refine(v => Object.keys(v).length > 1, 'Provide an ad field');
const appFields = { app_name: z.string().min(1).max(30), ios_app_id: z.string().min(1).optional(), android_app_url: z.string().min(1).optional(), icon_media_id: id, product_page_id: z.string().min(1).optional() };
const app = z.object(appFields).strict().refine(v => Boolean(v.ios_app_id || v.android_app_url), 'Provide an iOS or Android app');
const web = z.object({ url: https, block_preload: z.boolean().optional() }).strict();
const deepFields = { app_name: z.string().min(1).max(30), ios_app_id: z.string().min(1).optional(), android_app_url: z.string().min(1).optional(), icon_media_id: id, deep_link_uri: z.string().url(), web_view_fallback_url: https.optional(), fallback_type: z.enum(['APP_INSTALL', 'WEB_SITE']).optional(), product_page_id: z.string().optional() };
const deep = z.object(deepFields).strict().refine(v => Boolean(v.ios_app_id || v.android_app_url), 'Provide an iOS or Android app');
const creativeFields = { name: name.optional(), headline: z.string().min(1).max(34).optional(), brand_name: z.string().min(1).max(32).optional(), call_to_action: z.string().regex(/^[A-Z_]+$/).optional(), shareable: z.boolean().optional(), favorite_display_mode: z.enum(['SHOW', 'HIDE']).optional(), cta_color_display_mode: z.enum(['AUTO_COLOR_DETECTION', 'DEFAULT_COLOR']).optional(), top_snap_media_id: id.optional(), profile_id: id.optional(), web_view_properties: web.partial().optional(), app_install_properties: z.object(appFields).strict().partial().optional(), deep_link_properties: z.object(deepFields).strict().partial().optional() };
export const createCreative = z.object({ ...creativeFields, name, headline: z.string().min(1).max(34), profile_id: id, type: z.enum(['SNAP_AD', 'WEB_VIEW', 'APP_INSTALL', 'DEEP_LINK', 'PREVIEW', 'COMPOSITE', 'AD_TO_LENS']), top_snap_media_id: id.optional(), web_view_properties: web.optional(), app_install_properties: app.optional(), deep_link_properties: deep.optional(), preview_properties: z.object({ preview_media_id: id, preview_headline: z.string().min(1), logo_media_id: id.optional() }).strict().optional(), preview_creative_id: id.optional(), composite_properties: z.object({ creative_ids: z.array(id).min(1).max(100) }).strict().optional(), ad_to_lens_properties: z.object({ lens_media_id: id }).strict().optional() }).refine(v => v.type === 'PREVIEW' || v.type === 'COMPOSITE' || Boolean(v.top_snap_media_id), 'This creative type requires top_snap_media_id').refine(v => v.type !== 'WEB_VIEW' || Boolean(v.web_view_properties), 'WEB_VIEW requires web_view_properties').refine(v => v.type !== 'APP_INSTALL' || Boolean(v.app_install_properties), 'APP_INSTALL requires app_install_properties').refine(v => v.type !== 'DEEP_LINK' || Boolean(v.deep_link_properties), 'DEEP_LINK requires deep_link_properties').refine(v => v.type !== 'PREVIEW' || Boolean(v.preview_properties), 'PREVIEW requires preview_properties').refine(v => v.type !== 'COMPOSITE' || Boolean(v.preview_creative_id && v.composite_properties), 'COMPOSITE requires preview and child creatives').refine(v => v.type !== 'AD_TO_LENS' || Boolean(v.ad_to_lens_properties), 'AD_TO_LENS requires lens media');
export const updateCreative = z.object({ creative_id: id, ...creativeFields }).refine(v => Object.keys(v).length > 1, 'Provide a creative field');
export const createMedia = z.object({ name, type: z.enum(['IMAGE', 'VIDEO']), ai_content_source: z.literal('USER_AI_GEN').optional() });
export const uploadMedia = z.object({ snapchat_media_id: id, ...mediaSourceFields }).refine(v => Boolean(v.media_id) !== Boolean(v.file_path), 'Provide a project media_id or local file_path');
export const deleteEntity = z.object({ entity: z.enum(['campaigns', 'adsquads', 'ads']), resource_id: id });

export const account = { account_id: id }, page = { limit: z.number().int().min(1).max(1000).default(50), cursor: z.string().min(1).optional() };
export const read = <T extends z.ZodRawShape>(name: string, description: string, input: z.ZodObject<T>, handler: (input: z.output<z.ZodObject<T>>) => Promise<unknown>) => defineTool({ name, namespace: 'snapchat', description, input, annotations: { readOnly: true }, handler });
export const write = (name: string, description: string, payload: z.ZodObject, kind: 'create' | 'update' | 'remove' = 'update', sensitiveInputs?: string[]) => guardedWriteTool({ name, namespace: 'snapchat', provider: 'snapchat', description, payload, kind, sensitiveInputs });

export function snapchatCreativeTools(provider: SnapchatAdsProvider): AnyToolDefinition[] {
  return [
    read('snapchat_get_entity', 'Read one campaign, ad squad, ad, creative or media item and verify its account and parent hierarchy.', z.object({ ...account, entity: z.enum(['campaigns', 'adsquads', 'ads', 'creatives', 'media']), resource_id: id }), v => provider.creatives.owned(v.account_id, v.entity, v.resource_id)),
    read('snapchat_adsquads', 'Read ad-squad targeting, schedules, budgets and bids with native cursor pagination.', z.object({ ...account, campaign_id: id.optional(), ...page }), v => provider.creatives.page(v, 'adsquads')),
    read('snapchat_ads', 'Read ad settings, creative references and configured/review/delivery statuses.', z.object({ ...account, ad_squad_id: id.optional(), ...page }), v => provider.creatives.page(v, 'ads')),
    defineTool({ name: 'snapchat_creatives', namespace: 'snapchat', description: 'View selected-account creative copy and native image/video media. Shared creative copy edits affect all linked ads and trigger review.', input: z.object({ ...account, ...page, limit: z.number().int().min(1).max(50).default(20) }), output: creativesOutput.passthrough(), presentation: 'creatives', pagination: { cursorInput: 'cursor' }, annotations: { readOnly: true }, handler: v => provider.creatives.gallery(v) }),
    read('snapchat_media', 'List selected-account media metadata, upload readiness and native preview/download links.', z.object({ ...account, ...page }), v => provider.creatives.page(v, 'media')),
    read('snapchat_public_profiles', 'List Public Profile IDs already shared with this ad account. Does not create sharing policies or widen access.', z.object(account), v => provider.creatives.shared(v.account_id, 'public_profiles')),
    read('snapchat_targeting_options', 'Read native geo, demographic, device and interest choices. Country-specific dimensions require country_code.', z.object({ ...account, dimension: z.enum(['country', 'region', 'metro', 'postal_code', 'gender', 'language', 'age_group', 'connection_type', 'os_type', 'os_version', 'carrier', 'marketing_name', 'scls']), country_code: z.string().regex(/^[a-zA-Z]{2}$/).optional(), is_hec: z.boolean().optional(), os_type: z.enum(['iOS', 'Android']).optional(), ...page }), v => provider.creatives.targetingOptions(v)),
    write('snapchat_create_adsquad', 'Create an account-owned campaign’s ad squad, paused by policy. Budgets and bids are integer micros; explicit targeting is required. Deprecated MIN_ROAS is excluded.', createGroup, 'create'),
    write('snapchat_update_adsquad', 'Patch supplied name, schedule, placement or brand-safety fields without resetting omitted settings.', updateGroup),
    write('snapchat_update_targeting', 'Patch only supplied targeting dimensions; arrays replace their previous dimension. Targeting edits trigger review and can briefly pause delivery.', z.object({ ad_squad_id: id, targeting }).refine(v => Object.keys(v.targeting).length > 0, 'Provide targeting fields')),
    write('snapchat_set_adsquad_budget', 'Change the existing daily/lifetime ad-squad budget in integer micros, with current-value policy checks.', z.object({ ad_squad_id: id, budget_micros: micros.positive() })),
    write('snapchat_set_adsquad_bidding', 'Change bid strategy and/or monetary bid in integer micros. Preserves omitted settings and checks current monetary deltas.', z.object({ ad_squad_id: id, bid_strategy: bidStrategy.optional(), bid_micros: micros.positive().optional() }).refine(v => Boolean(v.bid_strategy || v.bid_micros), 'Provide a bid field')),
    write('snapchat_create_ad', 'Create a paused ad linked to an account-owned creative and ad squad; validates native creative/ad format compatibility.', createAd, 'create'),
    write('snapchat_update_ad', 'Patch an account-owned ad’s name, schedule or tracking tags. Use a new paused ad to select a different creative.', updateAd),
    ...(['adsquad', 'ad'] as const).map(entity => write(`snapchat_set_${entity}_status`, 'Pause or activate an account-owned child after checking its parent hierarchy.', z.object({ [entity === 'ad' ? 'ad_id' : 'ad_squad_id']: id, status }))),
    write('snapchat_create_creative', 'Create a reusable Snap, web, app, deep-link, story or lens-attachment creative from owned ready media and an already-shared Public Profile. Does not create or activate ads.', createCreative, 'create'),
    write('snapchat_update_creative', 'Patch supplied creative copy, CTA or attachment fields. All ads sharing this creative are affected and reviewed. Top Snap replacement is limited to unused creatives.', updateCreative),
    write('snapchat_create_media', 'Create an account-owned IMAGE/VIDEO media container. No bytes are uploaded until a separate checksum-bound upload is approved.', createMedia, 'create'),
    write('snapchat_upload_media', 'Upload SHA-256-bound image/video bytes to a PENDING_UPLOAD media container. Uses native multipart/chunk paths with exact media ownership checks.', uploadMedia),
    write('snapchat_delete_entity', 'Permanently delete a verified campaign, ad squad or ad. Prefer pausing for reversible delivery changes.', deleteEntity, 'remove'),
  ];
}
