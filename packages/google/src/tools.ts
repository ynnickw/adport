import { entityName, creativesOutput, defineTool, guardedWriteTool, landingUrl, type AnyToolDefinition } from '@adport/core';
import { z } from 'zod';
import type { GoogleAdsProvider } from './provider.js';
import { googlePlanningTools } from './planning.js';
import { googleAssetTools } from './assets.js';
import { googleAssetLinkTools } from './asset-links.js';
import { googleLabelTools } from './labels.js';
import { googleFieldMetadataTools } from './field-metadata.js';
import { googleHistoryTools } from './history.js';
import { googleAudienceTools } from './audiences.js';
import { googleConversionTools } from './conversions.js';
import { googleConversionGoalTools } from './conversion-goals.js';
import { googleDataManagerTools } from './data-manager.js';
import { googleExperimentTools } from './experiments.js';
import { googlePerformanceMaxTools } from './pmax.js';
import { googleTargetingTools } from './targeting.js';
import { googleNegativeKeywordTools } from './negative-keywords.js';
import { fieldMissingFinalUrls, googleKeywordTools, keywordUrlFields } from './keywords.js';

const statusSchema = z.enum(['ENABLED', 'PAUSED']);
const matchTypeSchema = z.enum(['EXACT', 'PHRASE', 'BROAD']);
const campaignTime = z.union([z.iso.date(), z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)])
  .refine((value) => Number.isFinite(Date.parse(value.replace(' ', 'T'))), 'Expected YYYY-MM-DD or YYYY-MM-DD HH:mm:ss');

/** Google counts the default text of codes such as {KeyWord:shoes} or {LOCATION(City):Berlin}, not the code around it. */
const shownText = (text: string) => text.replace(/\{[^{}():]+(?:\([^{}()]*\))?(?::([^{}]*))?\}/g, '$1');
const adText = (limit: number, min = 1) => z.string().min(min).refine(text => shownText(text).length <= limit, `Use at most ${limit} characters. Codes such as {KeyWord:default} count with their default text only`);

export const createCampaignPayload = z.object({
  name: z.string().min(1),
  daily_budget_micros: z.number().int().positive().describe('1 currency unit = 1,000,000 micros'),
  channel_type: z.enum(['SEARCH', 'DISPLAY', 'SHOPPING', 'VIDEO', 'PERFORMANCE_MAX']).default('SEARCH'),
  status: statusSchema.optional(),
  bidding_strategy: z.enum(['MANUAL_CPC', 'MAXIMIZE_CLICKS', 'MAXIMIZE_CONVERSIONS', 'MAXIMIZE_CONVERSION_VALUE']).default('MANUAL_CPC'),
  search_partners: z.boolean().optional().describe('SEARCH only; defaults false'),
  display_expansion: z.boolean().optional().describe('SEARCH only; defaults false'),
  location_ids: z.array(z.string().regex(/^\d+$/)).min(1).max(100).optional().describe('Google geo target constant IDs; omitted means unrestricted locations'),
  language_ids: z.array(z.string().regex(/^\d+$/)).min(1).max(100).optional().describe('Eligible non-Search campaigns only. Search language matching is automatic; omit this field for Search.'),
  location_presence_only: z.boolean().optional().describe('Target people in locations rather than people interested in them; defaults true when locations are specified'),
  start_time: campaignTime.optional().describe('First day in the account time zone, YYYY-MM-DD'),
  end_time: campaignTime.optional().describe('Last day in the account time zone, YYYY-MM-DD. Omit to run without an end date'),
});

export const setBiddingStrategyPayload = z.object({
  campaign_id: z.string(),
  strategy: z.enum(['MANUAL_CPC', 'MAXIMIZE_CLICKS', 'MAXIMIZE_CONVERSIONS', 'MAXIMIZE_CONVERSION_VALUE']),
  target_cpa_micros: z.number().int().positive().optional(),
  target_roas: z.number().positive().optional().describe('e.g. 3.5 = 350% return on ad spend'),
  cpc_bid_ceiling_micros: z.number().int().positive().optional(),
});

export const createRsaPayload = z.object({
  ad_group_id: z.string(),
  headlines: z.array(adText(30)).min(3).max(15),
  descriptions: z.array(adText(90)).min(2).max(4),
  final_urls: z.array(landingUrl).min(1),
  path1: adText(15, 0).optional(),
  path2: adText(15, 0).optional(),
});

export function googleTools(provider: GoogleAdsProvider): AnyToolDefinition[] {
  return [
    ...googlePlanningTools(provider),
    ...googleAssetTools(provider),
    ...googleAssetLinkTools(provider),
    ...googleLabelTools(provider),
    ...googleFieldMetadataTools(provider),
    ...googleHistoryTools(provider),
    ...googleAudienceTools(provider),
    ...googleConversionTools(provider),
    ...googleConversionGoalTools(provider),
    ...googleDataManagerTools(provider),
    ...googleExperimentTools(provider),
    ...googlePerformanceMaxTools(provider),
    ...googleTargetingTools(provider),
    ...googleNegativeKeywordTools(provider),
    ...googleKeywordTools(),
    defineTool({
      name: 'google_ads', namespace: 'google',
      description: 'Browse Google Ads with their actual text, final URLs, serving status and creative actions. Filter by campaign or ad group. Changes requested from the creative viewer return a preview before approval.',
      input: z.object({
        account_id: z.string(),
        campaign_id: z.string().regex(/^\d+$/).optional(),
        ad_group_id: z.string().regex(/^\d+$/).optional(),
        include_drafts: z.boolean().optional().describe('Include in-design experiment draft ads; off by default'),
        limit: z.number().int().positive().max(200).default(50),
      }),
      output: creativesOutput,
      presentation: 'creatives',
      annotations: { readOnly: true },
      handler: input => provider.listAds(input),
    }),
    defineTool({
      name: 'google_gaql',
      namespace: 'google',
      description:
        'Run a structured Google Ads (GAQL) query: pick a resource (campaign, ad_group, keyword_view, ad_group_criterion, change_event, ...), ' +
        'fields (e.g. campaign.name, metrics.clicks, segments.date), optional conditions and ordering. ' +
        "Conditions are raw GAQL predicates, e.g. \"segments.date DURING LAST_7_DAYS\" or \"campaign.status = 'ENABLED'\".",
      input: z.object({
        customer_id: z.string().describe('10-digit account id, dashes ok'),
        resource: z.string().min(1),
        fields: z.array(z.string()).min(1),
        conditions: z.array(z.string()).optional(),
        order_by: z.array(z.string()).optional(),
        include_drafts: z.boolean().optional().describe('Include in-design experiment draft campaigns and children; off by default'),
        limit: z.number().int().positive().max(10_000).default(200).describe('Most rows to return; truncated is true when there are more'),
      }),
      annotations: { readOnly: true },
      async handler(input) {
        const { rows, truncated = false } = await provider.gaqlSearch(input);
        return { rows, row_count: rows.length, truncated };
      },
    }),
    guardedWriteTool({
      name: 'google_create_campaign',
      namespace: 'google',
      description:
        'Create a campaign and non-shared budget atomically, with bidding and optional location/language targeting. ' +
        'Search defaults to Google Search only (no partners or Display expansion). Use google_gaql to resolve geo_target_constant and language_constant IDs. ' +
        'Ad groups, keywords and responsive search ads have separate explicit tools. Creation remains subject to paused-creation policy.',
      provider: 'google',
      kind: 'create',
      payload: createCampaignPayload,
    }),
    guardedWriteTool({
      name: 'google_set_campaign_schedule',
      namespace: 'google',
      description:
        'Change campaign start/end dates in the account time zone without changing its status. A date covers the whole day; ' +
        'only some campaign types accept a time of day. Omitted fields stay unchanged; end_time null removes the end date. ' +
        'Google refuses a new start date once the campaign has started.',
      provider: 'google',
      kind: 'update',
      payload: z.object({ campaign_id: z.string().regex(/^\d+$/), start_time: campaignTime.optional(), end_time: campaignTime.nullable().optional() })
        .refine((value) => value.start_time !== undefined || value.end_time !== undefined, 'Provide start_time or end_time'),
    }),
    guardedWriteTool({
      name: 'google_rename_campaign',
      namespace: 'google',
      description: 'Rename a campaign. Google requires a different name for every campaign that is not removed.',
      provider: 'google',
      kind: 'update',
      payload: z.object({ campaign_id: z.string().regex(/^\d+$/), name: entityName(1000) }),
    }),
    guardedWriteTool({
      name: 'google_rename_ad_group',
      namespace: 'google',
      description: 'Rename an ad group. Its name must differ from the other ad groups in the campaign.',
      provider: 'google',
      kind: 'update',
      payload: z.object({ ad_group_id: z.string().regex(/^\d+$/), name: entityName(255) }),
    }),
    guardedWriteTool({
      name: 'google_set_campaign_status',
      namespace: 'google',
      description: 'Enable or pause a campaign.',
      provider: 'google',
      kind: 'update',
      payload: z.object({ campaign_id: z.string(), status: statusSchema }),
    }),
    guardedWriteTool({
      name: 'google_remove_entity',
      namespace: 'google',
      description:
        'Permanently delete one campaign, ad group or ad (native remove, status REMOVED). Google cannot restore it; past results stay in reports. ' +
        'Prefer pausing. Experiment campaigns are refused. An ad also needs ad_group_id.',
      provider: 'google',
      kind: 'remove',
      destructive: true,
      payload: z.object({ entity: z.enum(['campaign', 'ad_group', 'ad']), resource_id: z.string().regex(/^\d+$/), ad_group_id: z.string().regex(/^\d+$/).optional() })
        .refine((value) => (value.entity === 'ad') === (value.ad_group_id !== undefined), 'Provide ad_group_id for an ad, and only for an ad'),
    }),
    guardedWriteTool({
      name: 'google_set_budget',
      namespace: 'google',
      description: "Change a campaign's daily budget. The preview warns when the budget is shared across campaigns.",
      provider: 'google',
      kind: 'update',
      payload: z.object({ campaign_id: z.string(), daily_budget_micros: z.number().int().positive() }),
    }),
    guardedWriteTool({
      name: 'google_set_bid_ceiling',
      namespace: 'google',
      description:
        "Set a campaign's max CPC bid ceiling (micros). Works for MAXIMIZE_CLICKS (target spend) and " +
        'TARGET_IMPRESSION_SHARE strategies; fails with guidance for others.',
      provider: 'google',
      kind: 'update',
      payload: z.object({
        campaign_id: z.string(),
        cpc_bid_ceiling_micros: z.number().int().positive().describe('1 currency unit = 1,000,000 micros'),
      }),
    }),
    guardedWriteTool({
      name: 'google_set_bidding_strategy',
      namespace: 'google',
      description:
        "Switch a campaign's bidding strategy: MANUAL_CPC, MAXIMIZE_CLICKS (optional cpc_bid_ceiling_micros), " +
        'MAXIMIZE_CONVERSIONS (optional target_cpa_micros), MAXIMIZE_CONVERSION_VALUE (optional target_roas). ' +
        'Also updates the target of the current strategy when the strategy stays the same.',
      provider: 'google',
      kind: 'update',
      payload: setBiddingStrategyPayload,
    }),
    guardedWriteTool({
      name: 'google_create_ad_group',
      namespace: 'google',
      description: 'Create a SEARCH_STANDARD ad group in a campaign.',
      provider: 'google',
      kind: 'create',
      payload: z.object({
        campaign_id: z.string(),
        name: z.string().min(1),
        cpc_bid_micros: z.number().int().positive().optional(),
      }),
    }),
    guardedWriteTool({
      name: 'google_set_ad_group_status',
      namespace: 'google',
      description: 'Enable or pause an ad group.',
      provider: 'google',
      kind: 'update',
      payload: z.object({ ad_group_id: z.string(), status: statusSchema }),
    }),
    guardedWriteTool({
      name: 'google_add_keywords',
      namespace: 'google',
      description: 'Add keywords (or negative keywords) to an ad group. For campaign-level or shared negatives, use google_add_campaign_negative_keywords or negative keyword lists.',
      provider: 'google',
      kind: 'create',
      payload: z.object({
        ad_group_id: z.string(),
        keywords: z.array(z.object({ text: z.string().min(1), match_type: matchTypeSchema, ...keywordUrlFields })).min(1),
        negative: z.boolean().default(false),
      }).refine(input => !input.negative || input.keywords.every(kw => !kw.final_urls?.length && !kw.final_mobile_urls?.length && !kw.tracking_url_template && !kw.final_url_suffix), 'Negative keywords cannot have URL fields')
        .refine(input => input.keywords.every(kw => !fieldMissingFinalUrls(kw)), 'Keyword mobile URLs, tracking templates and suffixes require final_urls'),
    }),
    guardedWriteTool({
      name: 'google_set_keyword_status',
      namespace: 'google',
      description: 'Enable or pause a keyword criterion.',
      provider: 'google',
      kind: 'update',
      payload: z.object({ ad_group_id: z.string(), criterion_id: z.string(), status: statusSchema }),
    }),
    guardedWriteTool({
      name: 'google_remove_keywords',
      namespace: 'google',
      description: 'PERMANENTLY remove keyword criteria from an ad group. Prefer google_set_keyword_status to pause.',
      provider: 'google',
      kind: 'remove',
      destructive: true,
      payload: z.object({ ad_group_id: z.string(), criterion_ids: z.array(z.string()).min(1) }),
    }),
    guardedWriteTool({
      name: 'google_set_ad_status',
      namespace: 'google',
      description: 'Enable or pause an existing ad in its ad group. Enabling an ad does not change its campaign or ad-group status.',
      provider: 'google',
      kind: 'update',
      payload: z.object({
        ad_group_id: z.string().regex(/^\d+$/),
        ad_id: z.string().regex(/^\d+$/),
        status: statusSchema,
      }),
    }),
    guardedWriteTool({
      name: 'google_update_responsive_search_ad',
      namespace: 'google',
      description: 'Edit an existing responsive search ad’s headlines, descriptions, final URLs or display paths. Omitted fields remain unchanged. Existing headline and description pinning is retained by position. Serving status does not change.',
      provider: 'google', kind: 'update',
      payload: z.object({
        ad_group_id: z.string().regex(/^\d+$/), ad_id: z.string().regex(/^\d+$/),
        headlines: z.array(adText(30)).min(3).max(15).optional().describe('Up to 30 characters each'),
        descriptions: z.array(adText(90)).min(2).max(4).optional().describe('Up to 90 characters each'),
        final_urls: z.array(landingUrl).min(1).max(10).optional(),
        path1: adText(15, 0).optional(), path2: adText(15, 0).optional(),
      }).refine(input => ['headlines', 'descriptions', 'final_urls', 'path1', 'path2'].some(key => input[key as keyof typeof input] !== undefined), 'Provide at least one content field'),
    }),
    guardedWriteTool({
      name: 'google_create_responsive_search_ad',
      namespace: 'google',
      description: 'Create a responsive search ad (3–15 headlines ≤30 chars, 2–4 descriptions ≤90 chars).',
      provider: 'google',
      kind: 'create',
      payload: createRsaPayload,
    }),
    guardedWriteTool({
      name: 'google_api_create',
      namespace: 'google',
      description:
        'Create resources through any Google Ads v25 mutate service using API-shaped create objects. Campaign status is forced to PAUSED and campaign-budget amounts are policy-checked.',
      provider: 'google',
      kind: 'create',
      payload: z.object({
        service: z.string().min(2).describe('REST mutate service, e.g. adGroupAds, assets, campaignCriteria'),
        creates: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
      }),
    }),
    guardedWriteTool({
      name: 'google_api_update',
      namespace: 'google',
      description:
        'Update non-budget resources through any Google Ads v25 mutate service. Budget updates must use google_set_budget.',
      provider: 'google',
      kind: 'update',
      payload: z.object({
        service: z.string().min(2),
        updates: z.array(z.object({
          update: z.record(z.string(), z.unknown()),
          update_mask: z.string().min(1),
        })).min(1).max(100),
      }),
    }),
    guardedWriteTool({
      name: 'google_api_remove',
      namespace: 'google',
      description: 'Permanently remove resources through any Google Ads v25 mutate service.',
      provider: 'google',
      kind: 'remove',
      destructive: true,
      payload: z.object({
        service: z.string().min(2),
        resource_names: z.array(z.string().min(1)).min(1).max(100),
      }),
    }),
  ];
}
