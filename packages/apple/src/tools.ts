import { entityName, defineTool, guardedWriteTool, mediaSourceFields, type AnyToolDefinition } from '@adport/core';
import { z } from 'zod';
import type { AppleAdsProvider } from './provider.js';
import { appleNativeTools } from './native-tools.js';
import { appleMapsTools } from './maps-tools.js';

const statusSchema = z.enum(['ENABLED', 'PAUSED']);
const idSchema = z.string().regex(/^\d+$/).refine((id) => Number.isSafeInteger(Number(id)) && Number(id) > 0, 'Expected a positive safe integer ID');
const keywordSchema = z.object({
  text: z.string().trim().min(1),
  match_type: z.enum(['BROAD', 'EXACT']),
  bid: z.number().positive().optional(),
  currency: z.string().length(3).optional(),
  status: statusSchema.default('PAUSED'),
}).refine((v) => (v.bid === undefined) === (v.currency === undefined), 'Provide bid and currency together');
const timestamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z?$/)
  .refine((v) => Number.isFinite(Date.parse(v.endsWith('Z') ? v : `${v}Z`)), 'Expected UTC date-time');
const scheduleFields = { start_time: timestamp.optional(), end_time: timestamp.nullable().optional() };
const hasSchedule = (value: { start_time?: string; end_time?: string | null }) => value.start_time !== undefined || value.end_time !== undefined;
const equalsFilter = z.object({ field: z.string().min(1), operator: z.literal('EQUALS').default('EQUALS'), value: z.array(z.string()).min(1) });
// A negative keyword without an ad group belongs to the campaign. Apple takes the null operators without a value.
const negativeKeywordFilter = z.object({
  field: z.string().min(1), operator: z.enum(['EQUALS', 'IS_NULL', 'IS_NOT_NULL']).default('EQUALS'), value: z.array(z.string()).min(1).optional(),
}).refine((filter) => (filter.operator === 'EQUALS') === (filter.value !== undefined), 'EQUALS needs a value. IS_NULL and IS_NOT_NULL take none');

export function appleTools(provider: AppleAdsProvider): AnyToolDefinition[] {
  return [
    ...appleNativeTools(provider),
    ...appleMapsTools(provider),
    ...([
      ['ad_group', 'ad_group_id'], ['keyword', 'keyword_id'], ['ad', 'ad_id'],
    ] as const).map(([entity, id]) => guardedWriteTool({
      name: `apple_set_${entity}_status`,
      namespace: 'apple',
      provider: 'apple',
      kind: 'update',
      description: `Enable or pause an existing Apple Ads ${entity.replaceAll('_', ' ')}. Parent campaign and ad-group statuses remain independent.`,
      payload: z.object({ [id]: idSchema, status: statusSchema }),
    })),
    ...([
      ['adgroups', '', equalsFilter],
      ['keywords', ' Apple requires a campaignId or adGroupId filter unless you pass resource_id.', equalsFilter],
      ['negative-keywords', ' Apple requires an adGroupId filter unless you pass resource_id. For negatives set on the campaign itself, filter by campaignId and adGroupId IS_NULL. IS_NOT_NULL returns those of all its ad groups.', negativeKeywordFilter],
      ['product-pages', '', equalsFilter],
    ] as const).map(([resource, requiredFilter, filterSchema]) => defineTool({
      name: `apple_${resource.replaceAll('-', '_')}`,
      namespace: 'apple',
      description: `Read Apple ${resource}, including all returned targeting, bids, match types, statuses and creative destinations. Use resource_id for a single record, or filters and offset for paginated queries.${requiredFilter}`,
      input: z.object({
        account_id: idSchema,
        resource_id: z.string().regex(/^[A-Za-z0-9-]+$/).optional(),
        filters: z.array(filterSchema).default([]),
        offset: z.number().int().nonnegative().default(0),
        limit: z.number().int().positive().max(1000).default(100),
      }),
      annotations: { readOnly: true },
      handler: (input) => provider.apiRead({
        account_id: input.account_id,
        method: input.resource_id ? 'GET' : 'POST',
        path: input.resource_id ? `${resource}/${input.resource_id}` : `${resource}/query`,
        ...(input.resource_id ? {} : { body: { filters: input.filters, pagination: { offset: input.offset, pageSize: input.limit, fetchTotalCount: true } } }),
      }),
    })),
    guardedWriteTool({
      name: 'apple_create_keywords', namespace: 'apple', provider: 'apple', kind: 'create',
      description: 'Create up to 100 keywords in one preview/apply pair. Inherit the ad-group bid by omitting bid and currency. The batch disallows partial success; created keywords default to PAUSED.',
      payload: z.object({ ad_group_id: idSchema, keywords: z.array(keywordSchema).min(1).max(100) }),
    }),
    guardedWriteTool({
      name: 'apple_create_negative_keywords', namespace: 'apple', provider: 'apple', kind: 'create',
      description: 'Add campaign OR ad-group negative keywords in one preview/apply pair. Exclusions are ENABLED to prevent matching; this does not enable campaigns or ads.',
      payload: z.object({ campaign_id: idSchema.optional(), ad_group_id: idSchema.optional(), keywords: z.array(z.object({ text: z.string().trim().min(1), match_type: z.enum(['BROAD', 'EXACT']) })).min(1).max(100) })
        .refine((v) => Boolean(v.campaign_id) !== Boolean(v.ad_group_id), 'Specify exactly one campaign_id or ad_group_id'),
    }),
    guardedWriteTool({
      name: 'apple_rename_campaign', namespace: 'apple', provider: 'apple', kind: 'update',
      description: 'Rename a campaign. Apple requires a different name for every campaign in the account.',
      payload: z.object({ campaign_id: idSchema, name: entityName(200) }),
    }),
    guardedWriteTool({
      name: 'apple_rename_ad_group', namespace: 'apple', provider: 'apple', kind: 'update',
      description: 'Rename an ad group. Its name must differ from the other ad groups in the campaign.',
      payload: z.object({ ad_group_id: idSchema, name: entityName(200) }),
    }),
    guardedWriteTool({
      name: 'apple_set_campaign_schedule', namespace: 'apple', provider: 'apple', kind: 'update',
      description: 'Edit campaign start/end dates in UTC without changing serving status. Omitted fields remain unchanged; end_time null removes the end date. Ad groups keep their own end dates; the preview names those ending earlier.',
      payload: z.object({ campaign_id: idSchema, ...scheduleFields }).refine(hasSchedule, 'Provide start_time or end_time'),
    }),
    guardedWriteTool({
      name: 'apple_set_ad_group_schedule', namespace: 'apple', provider: 'apple', kind: 'update',
      description: 'Edit ad-group start/end dates in UTC without changing serving status. Omitted fields remain unchanged; end_time null removes the ad-group end date so it follows the campaign.',
      payload: z.object({ ad_group_id: idSchema, ...scheduleFields }).refine(hasSchedule, 'Provide start_time or end_time'),
    }),
    guardedWriteTool({
      name: 'apple_create_creative', namespace: 'apple', provider: 'apple', kind: 'create',
      description: 'Create a default or custom product page creative. Default creatives are unique per app/account; reuse an existing apple_creatives ID. Copy and visuals come from App Store Connect. Use apple_product_pages for a custom product_page_id.',
      payload: z.object({ name: z.string().min(1), adam_id: idSchema, product_page_id: z.string().uuid().optional() }),
    }),
    guardedWriteTool({
      name: 'apple_create_ad', namespace: 'apple', provider: 'apple', kind: 'create',
      description: 'Create a PAUSED ad linked to an existing VALID creative (including a custom product page). Does not enable the campaign.',
      payload: z.object({ name: z.string().min(1), ad_group_id: idSchema, creative_id: idSchema, status: statusSchema.default('PAUSED') }),
    }),
    defineTool({
      name: 'apple_api_read',
      namespace: 'apple',
      description:
        'Call any documented Apple Ads Platform API v1 read, query, insight, suggestion, recommendation-query, or report endpoint.',
      input: z.object({
        account_id: z.string().optional().describe('Apple Ads adAccountId; omit only for unscoped endpoints such as acls and me'),
        method: z.enum(['GET', 'POST']).default('GET'),
        path: z.string().min(1).describe('Relative v1 path, for example campaigns/query or reports/apps/campaigns/query'),
        body: z.record(z.string(), z.unknown()).optional().describe('Query, reporting, insight, or suggestion request for POST reads'),
      }),
      annotations: { readOnly: true },
      async handler(input) {
        return provider.apiRead(input);
      },
    }),
    defineTool({
      name: 'apple_campaigns',
      namespace: 'apple',
      description:
        'List Apple Ads Platform API v1 campaigns for an ad account.',
      input: z.object({
        account_id: z.string().describe('Apple Ads ad account id (adAccountId)'),
        limit: z.number().int().positive().max(1000).default(100),
        offset: z.number().int().nonnegative().default(0),
      }),
      annotations: { readOnly: true },
      async handler(input) {
        const campaigns = await provider.listCampaigns(input.account_id, input.limit, input.offset);
        return { campaigns };
      },
    }),
    guardedWriteTool({
      name: 'apple_create_campaign',
      namespace: 'apple',
      description:
        'Create an Apple Ads Platform API v1 App Store campaign (search results, TAPS billing). ' +
        'daily_budget is a float in whole currency units; adam_id is the App Store app id. ' +
        'Apple has no dry run. Previews are client-side diffs.',
      provider: 'apple',
      kind: 'create',
      payload: z.object({
        name: z.string().min(1),
        adam_id: z.number().int().positive().describe('App Store app id (adamId)'),
        countries_or_regions: z.array(z.string().length(2)).min(1),
        placement: z.enum(['APPSTORE_SEARCH_RESULTS', 'APPSTORE_SEARCH_TAB', 'APPSTORE_TODAY_TAB', 'APPSTORE_PRODUCT_PAGES']).default('APPSTORE_SEARCH_RESULTS'),
        daily_budget: z.number().positive(),
        currency: z.string().length(3).describe('Org currency, e.g. USD/EUR'),
        status: statusSchema.optional(),
        start_time: timestamp.optional().describe('UTC start: YYYY-MM-DDTHH:mm:ss.SSS. Omit to start when enabled'),
        end_time: timestamp.optional().describe('UTC end. Omit to run without an end date'),
      }),
    }),
    guardedWriteTool({
      name: 'apple_set_campaign_status',
      namespace: 'apple',
      description: 'Enable or pause an Apple Ads campaign.',
      provider: 'apple',
      kind: 'update',
      payload: z.object({ campaign_id: z.string(), status: statusSchema }),
    }),
    guardedWriteTool({
      name: 'apple_create_ad_group',
      namespace: 'apple',
      description:
        'Create an Apple Ads Platform API v1 App Store ad group using CPT pricing and a MANUAL_CPT/TAP bid strategy. The typed tool emits the documented bidStrategy.bid Money shape.',
      provider: 'apple',
      kind: 'create',
      payload: z.object({
        campaign_id: z.string().min(1),
        name: z.string().min(1),
        bid: z.number().positive(),
        currency: z.string().length(3),
        status: statusSchema.optional(),
        device_classes: z.array(z.enum(['IPHONE', 'IPAD'])).min(1).optional(),
        automated_keywords_opt_in: z.boolean().optional(),
        start_time: timestamp.describe('Required UTC start time: YYYY-MM-DDTHH:mm:ss.SSS, optional Z'),
        end_time: timestamp.optional(),
      }),
    }),
    guardedWriteTool({
      name: 'apple_create_keyword',
      namespace: 'apple',
      description:
        'Create a documented Apple Ads Platform API v1 keyword. Omit bid and currency together to inherit the ad-group bid.',
      provider: 'apple',
      kind: 'create',
      payload: z.object({
        ad_group_id: z.string().min(1),
        text: z.string().min(1),
        match_type: z.enum(['BROAD', 'EXACT']),
        bid: z.number().positive().optional(),
        currency: z.string().length(3).optional(),
        status: statusSchema.optional(),
      }).refine((value) => (value.bid === undefined) === (value.currency === undefined), {
        message: 'bid and currency must be provided together',
      }),
    }),
    guardedWriteTool({
      name: 'apple_set_budget',
      namespace: 'apple',
      description: "Change an Apple Ads campaign's daily budget (float, whole currency units).",
      provider: 'apple',
      kind: 'update',
      payload: z.object({ campaign_id: z.string(), daily_budget: z.number().positive() }),
    }),
    guardedWriteTool({
      name: 'apple_api_create',
      namespace: 'apple',
      description:
        'Create a documented Apple Ads Platform API v1 entity using a relative endpoint and API-shaped body. ' +
        'For adgroups, v1 requires pricingModel and bidStrategy.bid Money; defaultBid and defaultBidAmount are not v1 fields. ' +
        'Also supports keyword and negative-keyword bulk-create. New campaigns, ad groups, ads and keywords are set to PAUSED; budget/bid Money fields are reported to policy.',
      provider: 'apple',
      kind: 'create',
      payload: z.object({
        path: z.string().min(1),
        body: z.record(z.string(), z.unknown()),
      }),
    }),
    guardedWriteTool({
      name: 'apple_api_update',
      namespace: 'apple',
      description:
        'Update a documented non-monetary Apple Ads Platform API v1 entity. Also supports keyword and negative-keyword bulk-update. Budget/bid changes are rejected here and require typed tools with current-value policy checks.',
      provider: 'apple',
      kind: 'update',
      payload: z.object({
        path: z.string().min(1),
        body: z.record(z.string(), z.unknown()),
      }),
    }),
    guardedWriteTool({
      name: 'apple_api_delete',
      namespace: 'apple',
      description: 'Delete a documented Apple Ads Platform API v1 campaign-management entity by relative path.',
      provider: 'apple',
      kind: 'remove',
      destructive: true,
      payload: z.object({ path: z.string().min(1) }),
    }),
    guardedWriteTool({
      name: 'apple_upload_asset',
      namespace: 'apple',
      description:
        'Upload a PNG, JPG/JPEG, or HEIC creative asset for a Business Brand. SHA-256 binds exact bytes to approval. Hosted calls require a project media_id; file_path is local-only.',
      provider: 'apple',
      kind: 'create',
      payload: z.object({
        ...mediaSourceFields,
        promoted_object_id: z.string().min(1),
        promoted_object_type: z.literal('BUSINESS_BRAND').default('BUSINESS_BRAND'),
      }).refine(value => Number(Boolean(value.file_path)) + Number(Boolean(value.media_id)) === 1, 'Choose media_id or file_path'),
    }),
    guardedWriteTool({
      name: 'apple_apply_recommendations',
      namespace: 'apple',
      description:
        'Apply Apple Ads v1 daily-budget or target-CPA recommendations. The provider re-queries every recommendation and policy-checks the current and proposed Money values before apply.',
      provider: 'apple',
      kind: 'update',
      payload: z.object({
        category: z.enum(['daily_budget', 'target_cpa']),
        promoted_object_id: z.string().min(1),
        promoted_object_type: z.enum(['APPSTORE_APP', 'BUSINESS_BRAND']),
        recommendations: z.array(z.object({
          id: z.string().min(1),
          applied_amount: z.number().positive().optional(),
          currency: z.string().length(3).optional(),
        })).min(1),
      }),
    }),
    guardedWriteTool({
      name: 'apple_dismiss_recommendations',
      namespace: 'apple',
      description: 'Dismiss Apple Ads v1 daily-budget or target-CPA recommendations through the normal preview/apply gate.',
      provider: 'apple',
      kind: 'update',
      payload: z.object({
        category: z.enum(['daily_budget', 'target_cpa']),
        promoted_object_id: z.string().min(1),
        promoted_object_type: z.enum(['APPSTORE_APP', 'BUSINESS_BRAND']),
        recommendation_ids: z.array(z.string().min(1)).min(1),
      }),
    }),
    guardedWriteTool({
      name: 'apple_set_bid',
      namespace: 'apple',
      description:
        'Change a v1 campaign, ad-group, or keyword bid after fetching the current Money value for policy enforcement.',
      provider: 'apple',
      kind: 'update',
      payload: z.object({
        resource_type: z.enum(['campaign', 'ad_group', 'keyword']),
        resource_id: z.string().min(1),
        amount: z.number().positive(),
        currency: z.string().length(3).optional(),
      }),
    }),
    guardedWriteTool({
      name: 'apple_set_shared_budget',
      namespace: 'apple',
      description: 'Change an Apple Ads v1 shared-budget value after fetching its current Money value.',
      provider: 'apple',
      kind: 'update',
      payload: z.object({
        shared_budget_id: z.string().min(1),
        amount: z.number().positive(),
        currency: z.string().length(3).optional(),
      }),
    }),
  ];
}
