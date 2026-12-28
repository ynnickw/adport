import { creativesOutput, defineTool, guardedWriteTool, type AnyToolDefinition } from '@adport/core';
import { z } from 'zod';
import type { AppleEnvelope } from './client.js';
import type { AppleAdsProvider } from './provider.js';

export const appleId = z.string().regex(/^\d+$/).refine(value => Number.isSafeInteger(Number(value)) && Number(value) > 0, 'Expected a positive safe integer ID');
const offset = z.number().int().nonnegative().default(0);
const limit = z.number().int().positive().max(1000).default(100);
const filter = z.object({ field: z.string().min(1), operator: z.enum(['EQUALS', 'GREATER_THAN', 'LESS_THAN', 'IN', 'LIKE', 'STARTS_WITH', 'CONTAINS', 'ENDS_WITH', 'CONTAINS_ANY', 'CONTAINS_ALL', 'BETWEEN', 'GREATER_THAN_OR_EQUAL_TO', 'LESS_THAN_OR_EQUAL_TO', 'NOT_EQUALS']).default('EQUALS'), value: z.unknown() });
const filters = z.array(filter).default([]);
const sorting = z.array(z.object({ field: z.string().min(1), order: z.enum(['ASC', 'DESC']) })).default([]);
const date = z.iso.date();
const reporting = z.object({
  account_id: appleId,
  entity: z.enum(['campaigns', 'adgroups', 'ads', 'keywords', 'searchterms']),
  campaign_id: appleId.optional(),
  start: date, end: date,
  time_zone: z.enum(['UTC', 'ORTZ']).optional(),
  granularity: z.enum(['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY']).optional(),
  group_by: z.array(z.enum(['deviceClass', 'ageRange', 'gender', 'countryCode', 'adminArea', 'locality', 'countryOrRegion'])).default([]),
  filters, sorting, fields: z.array(z.string().min(1)).optional(),
  include_empty: z.boolean().default(false), offset, limit,
}).superRefine((value, ctx) => {
  if (value.end < value.start) ctx.addIssue({ code: 'custom', path: ['end'], message: 'End must be on or after start' });
  if (value.entity !== 'campaigns' && !value.campaign_id) ctx.addIssue({ code: 'custom', path: ['campaign_id'], message: 'Child reports require campaign_id' });
  if (value.entity === 'searchterms' && (value.time_zone === 'UTC' || value.include_empty)) ctx.addIssue({ code: 'custom', message: 'Search-term reports require ORTZ and do not support empty metric rows' });
  if (['ads', 'searchterms'].includes(value.entity) && value.granularity === 'HOURLY') ctx.addIssue({ code: 'custom', path: ['granularity'], message: 'This report does not support hourly granularity' });
  const allowed = value.entity === 'ads' ? ['countryOrRegion'] : ['keywords', 'searchterms'].includes(value.entity) || value.granularity === 'HOURLY' ? ['deviceClass', 'countryOrRegion'] : null;
  if (allowed && value.group_by.some(field => !allowed.includes(field))) ctx.addIssue({ code: 'custom', path: ['group_by'], message: `Supported breakdowns: ${allowed.join(', ')}` });
});
const promoted = { promoted_object_id: z.string().min(1), promoted_object_type: z.enum(['APPSTORE_APP', 'BUSINESS_BRAND']) };
const targetingData = z.object({ include: z.array(z.string()).nullable().optional(), exclude: z.array(z.string()).nullable().optional() }).strict().nullable();
const campaignDimension = z.object({ include: z.array(z.string()).nullable().optional() }).strict().nullable();
const campaignTargeting = z.object({ supplyPlacement: campaignDimension.optional(), countryOrRegion: campaignDimension.optional() }).strict();
const groupTargeting = z.object(Object.fromEntries(['country', 'adminArea', 'locality', 'postalCode', 'deviceClass', 'minAge', 'maxAge', 'gender', 'appCategory', 'appDownloader', 'daypart', 'radius', 'locationGroup', 'travelIntent'].map(key => [key, targetingData.optional()]))).strict();

function pageResult<T>(response: AppleEnvelope<T>, offset: number) {
  const count = response.pagination?.totalCount;
  const next = offset + (Array.isArray(response.result) ? response.result.length : 0);
  return response.pagination?.offset === offset && typeof count === 'number' && Number.isSafeInteger(count) && next > offset && next < count
    ? { ...response, next_offset: next, truncated: true }
    : response;
}

const applePaging = { cursorInput: 'offset', cursorOutput: 'next_offset' };

export function appleNativeTools(provider: AppleAdsProvider): AnyToolDefinition[] {
  const read = <T extends z.ZodRawShape>(name: string, description: string, input: z.ZodObject<T>, handler: (input: z.output<z.ZodObject<T>>) => Promise<unknown>, pagination?: AnyToolDefinition['pagination']) =>
    defineTool({ name, namespace: 'apple', description, input, annotations: { readOnly: true }, ...(pagination ? { pagination } : {}), handler });
  const write = (name: string, description: string, payload: z.ZodObject, kind: 'update' | 'remove' = 'update') =>
    guardedWriteTool({ name, namespace: 'apple', provider: 'apple', description, payload, kind, ...(kind === 'remove' ? { destructive: true } : {}) });
  return [
    read('apple_report', 'Read native App Store campaign, ad-group, ad, keyword or search-term metrics, metadata and breakdowns. Preserves granular rows and pagination. Search terms use account time (ORTZ). Revenue is unavailable.', reporting, input => provider.native.report(input)),
    read('apple_search_apps', 'Find owned or advertised App Store apps, or search by name/ID and storefront. Returns Apple metadata and eligibility without changing account access.', z.object({ account_id: appleId, query: z.string().trim().min(2).optional(), owned_only: z.boolean().optional(), adam_ids: z.array(appleId).min(1).max(100).optional(), storefronts: z.array(z.string().regex(/^[A-Z]{2}$/)).optional(), offset, limit }).refine(value => Boolean(value.query || value.owned_only || value.adam_ids?.length), 'Specify query, owned_only or adam_ids').refine(value => !value.adam_ids || !(value.query || value.owned_only || value.storefronts?.length), 'Look up adam_ids on their own, without query, owned_only or storefronts'), input => provider.native.searchApps(input)),
    read('apple_search_geo', 'Discover Apple targeting location IDs and eligibility. Supply source selects App Store or Maps; returned eligibility must be checked before targeting.', z.object({ account_id: appleId, query: z.string().trim().refine(value => value === '*' || value.length >= 2).default('*'), supply_source: z.enum(['APPSTORE', 'MAPS']).default('APPSTORE'), entity: z.enum(['Country', 'AdminArea', 'Locality', 'PostalCode']).optional(), country_code: z.string().regex(/^[A-Z]{2}$/).optional(), eligible_only: z.boolean().default(false), offset, limit }).refine(value => value.country_code || !value.entity || value.entity === 'Country', { path: ['country_code'], message: 'Pass country_code for this entity. Without it, Apple searches only the United States' }), input => provider.native.searchGeo(input)),
    ...(['recommendations', 'suggestions'] as const).map(family => read(`apple_${family}`, `Query Apple ${family} for an explicit promoted app or business brand. Returns native recommendation IDs and values; querying never applies or dismisses them.`, z.object({ account_id: appleId, ...promoted, category: family === 'recommendations' ? z.enum(['daily-budgets', 'target-cpas']) : z.enum(['keywords', 'phrases', 'categories', 'target-cpas']), offset, limit }), async input => pageResult(await provider.native.recommendations(family, input), input.offset), applePaging)),
    read('apple_search_suggestions', 'Look up phrase or category popularity using exact terms or a partial search. Uses the SEARCH route, without requiring access to a promoted app or brand.', z.object({ account_id: appleId, category: z.enum(['phrases', 'categories']), terms: z.array(z.string().trim().min(1)).min(1).max(100).optional(), query: z.string().trim().min(2).optional(), offset, limit }).refine(value => Boolean(value.terms) !== Boolean(value.query), 'Choose exact terms or a partial query'), async input => pageResult(await provider.native.searchSuggestions(input), input.offset), applePaging),
    read('apple_impression_share', 'Read native App Store impression-share insights for an app. DAILY or WEEKLY_SUN_SAT UTC periods; no synthetic percentage is inferred for suppressed results.', z.object({ account_id: appleId, promoted_object_id: appleId, start: date, end: date, granularity: z.enum(['DAILY', 'WEEKLY_SUN_SAT']).default('DAILY'), slot: z.enum(['FIRST_SLOT', 'ALL_SLOTS']).default('ALL_SLOTS'), filters, sorting, offset, limit }).refine(value => value.end >= value.start, 'End must be on or after start'), input => provider.native.insights('impression-share', input)),
    read('apple_search_term_popularity', 'Read native App Store search-term popularity for complete UTC weekly or monthly periods. Filters and provider suppression remain visible.', z.object({ account_id: appleId, start: date, end: date, granularity: z.enum(['WEEKLY_SUN_SAT', 'MONTHLY']).default('WEEKLY_SUN_SAT'), fields: z.array(z.enum(['rankInGenre', 'searchPopularityInGenre', 'searchPopularity1to100', 'searchPopularity1to5'])).default(['rankInGenre', 'searchPopularity1to100', 'searchPopularity1to5']), filters, sorting, offset, limit }).refine(value => value.end >= value.start, 'End must be on or after start'), input => provider.native.insights('search-term-popularity', input)),
    ...(['assets', 'business-brands', 'locations', 'location-groups', 'shared-budgets'] as const).map(resource => read(`apple_${resource.replaceAll('-', '_')}`, `Read Apple ${resource} with native fields and pagination. Availability depends on account role, promoted object and regional eligibility.`, z.object({ account_id: appleId, filters, sorting, offset, limit }), input => provider.native.query(resource, input))),
    read('apple_app_eligibility', 'Check eligibility for an App Store app by placement, country and device before campaign creation. Returns actual ELIGIBLE/INELIGIBLE rows and minimum age.', z.object({ account_id: appleId, adam_id: appleId, filters, offset, limit }), input => provider.native.query('eligibilities/apps', { ...input, filters: [{ field: 'adamId', operator: 'EQUALS', value: Number(input.adam_id) }, ...input.filters] })),
    read('apple_supported_languages', 'Query Apple supported app languages and locale metadata; filters include countryCode and name.', z.object({ account_id: appleId, filters, sorting, offset, limit }), input => provider.native.query('metadata/apps/supported-languages', input)),
    read('apple_change_history', 'Read Apple audit summaries for explicit entity types in a UTC event-time range. Native user, transaction and entity metadata are preserved.', z.object({ account_id: appleId, start_time: z.iso.datetime(), end_time: z.iso.datetime(), entity_types: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9]+$/)).min(1), filters, sorting, offset, limit }).refine(value => value.end_time > value.start_time, 'End must be after start'), async input => pageResult(await provider.native.query('change-history', { ...input, filters: [...input.filters, { field: 'entityType', operator: 'IN', value: input.entity_types }, { field: 'eventTime', operator: 'BETWEEN', value: [input.start_time.replace(/Z$/, ''), input.end_time.replace(/Z$/, '')] }] }), input.offset), applePaging),
    ...(['ads', 'creatives'] as const).map(resource => defineTool({ name: `apple_${resource}`, namespace: 'apple', description: `Read Apple ${resource} configuration with creative viewing and guarded edit actions. Apple product-page creatives may provide a destination without a media preview.`, input: z.object({ account_id: appleId, resource_id: appleId.optional(), filters, offset, limit }), output: creativesOutput.extend({ result: z.unknown(), pagination: z.unknown().optional() }), presentation: 'creatives', annotations: { readOnly: true }, handler: input => provider.native.creatives(resource, input) })),
    write('apple_update_targeting', 'Edit only supplied campaign or ad-group targeting dimensions. A supplied dimension replaces its include/exclude lists; null clears that dimension. Omitted dimensions and serving status remain unchanged.', z.object({ resource_type: z.enum(['campaign', 'ad_group']), resource_id: appleId, targeting: z.union([campaignTargeting, groupTargeting]).refine(value => Object.keys(value).length > 0, 'Provide a targeting dimension') }).superRefine((value, ctx) => { const schema = value.resource_type === 'campaign' ? campaignTargeting : groupTargeting; if (!schema.safeParse(value.targeting).success) ctx.addIssue({ code: 'custom', path: ['targeting'], message: 'Targeting dimensions must match resource_type' }); })),
    write('apple_update_ad', 'Rename an account-owned Apple ad. Creative association and status remain unchanged; create another paused ad to use a different creative.', z.object({ ad_id: appleId, name: z.string().trim().min(1).max(255) })),
    write('apple_update_creative', 'Rename an Apple creative or replace its complete creativeSpec using the native format. Content edits may affect every ad sharing this creative and require Apple review. Destination and creative type cannot be changed.', z.object({ creative_id: appleId, name: z.string().trim().min(1).max(255).optional(), creative_spec: z.record(z.string(), z.unknown()).nullable().optional() }).refine(value => value.name !== undefined || value.creative_spec !== undefined, 'Provide name or creative_spec')),
    write('apple_update_brand_creative_copy', 'Edit one existing locale of Maps promotional text, preserving other locales, assets and format. Changes affect ads sharing this creative and may require review. App Store copy is managed in App Store Connect.', z.object({ creative_id: appleId, locale: z.string().regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/), promo_text: z.string().trim().min(1) })),
    write('apple_set_search_match', 'Enable or disable automated keyword matching for an account-owned ad group. Campaign, ad-group and keyword statuses remain unchanged; automatedKeywordsRequired can prevent disabling.', z.object({ ad_group_id: appleId, enabled: z.boolean() })),
    write('apple_delete_resource', 'Permanently delete an account-owned campaign, ad group, ad, creative, keyword, negative keyword, asset or location group. Apple does not allow deleting default product-page creatives. Deletion may affect dependent resources.', z.object({ resource_type: z.enum(['campaign', 'ad_group', 'ad', 'creative', 'keyword', 'negative_keyword', 'asset', 'location_group']), resource_id: z.string().regex(/^[A-Za-z0-9-]+$/) }), 'remove'),
  ];
}
