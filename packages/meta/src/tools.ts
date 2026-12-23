import { defineTool, guardedWriteTool, type AnyToolDefinition } from '@adport/core';
import { z } from 'zod';
import type { MetaAdsProvider } from './provider.js';
import { metaCreativeTools } from './creative-tools.js';
import { metaAudienceTools } from './audiences.js';
import { metaConversionTools } from './conversions.js';
import { apiReadOutput, campaignOutput, campaignsOutput, insightsOutput, pageEngagementOutput, pagesOutput } from './outputs.js';
import { adSetAppPromotedObject, appPromotedObject, advertisableApplicationsOutput } from './app-schemas.js';

const statusSchema = z.enum(['ACTIVE', 'PAUSED']);
const dateTime = z.iso.datetime({ offset: true });

// Current outcome-based objectives (legacy values exist but new campaigns should use these).
const objectiveSchema = z.enum([
  'OUTCOME_APP_PROMOTION',
  'OUTCOME_AWARENESS',
  'OUTCOME_ENGAGEMENT',
  'OUTCOME_LEADS',
  'OUTCOME_SALES',
  'OUTCOME_TRAFFIC',
]);

const specialAdCategorySchema = z.enum([
  'NONE',
  'EMPLOYMENT',
  'HOUSING',
  'CREDIT',
  'ISSUES_ELECTIONS_POLITICS',
  'ONLINE_GAMBLING_AND_GAMING',
  'FINANCIAL_PRODUCTS_SERVICES',
]);

export function metaTools(provider: MetaAdsProvider): AnyToolDefinition[] {
  return [
    ...metaCreativeTools(provider),
    ...metaAudienceTools(provider),
    ...metaConversionTools(provider),
    defineTool({
      name: 'meta_advertisable_applications',
      namespace: 'meta',
      description: 'Find the Meta application IDs and store URLs available to the selected ad account for app-promotion campaigns. Continue next_cursor as after. Does not return app credentials.',
      input: z.object({
        account_id: z.string().regex(/^(act_)?\d+$/),
        app_id: z.string().regex(/^\d+$/).optional(),
        limit: z.number().int().min(1).max(100).default(50),
        after: z.string().min(1).max(4096).regex(/^[^\u0000-\u001f\u007f]+$/).optional(),
      }),
      output: advertisableApplicationsOutput,
      pagination: { cursorInput: 'after', cursorOutput: 'next_cursor' },
      annotations: { readOnly: true, openWorld: false },
      handler: input => provider.advertisableApplications(input),
    }),
    defineTool({
      name: 'meta_list_campaigns',
      namespace: 'meta',
      description: 'List campaigns in one connected Meta ad account with their names, delivery status, objectives and budgets. Budget strings are minor currency units. Does not change campaigns.',
      input: z.object({ account_id: z.string().regex(/^(act_)?\d+$/), limit: z.number().int().positive().max(5000).default(200) }),
      output: campaignsOutput,
      annotations: { readOnly: true, openWorld: false },
      handler: input => provider.listCampaigns(input),
    }),
    defineTool({
      name: 'meta_get_campaign',
      namespace: 'meta',
      description: 'Read one Meta campaign by ID, verifying that it belongs to the selected connected ad account. Returns name, delivery status, objective and budgets in minor currency units. Does not change the campaign.',
      input: z.object({ account_id: z.string().regex(/^(act_)?\d+$/), campaign_id: z.string().regex(/^\d+$/) }),
      output: campaignOutput,
      annotations: { readOnly: true, openWorld: false },
      handler: input => provider.getCampaign(input),
    }),
    defineTool({
      name: 'meta_list_pages',
      namespace: 'meta',
      description:
        'List the Facebook Pages the connected user can access, including their Page roles/tasks. Uses pages_show_list and never returns Page access tokens.',
      input: z.object({}),
      output: pagesOutput,
      annotations: { readOnly: true, openWorld: false },
      async handler() {
        const pages = await provider.listPages();
        return { pages, page_count: pages.length };
      },
    }),
    defineTool({
      name: 'meta_page_engagement',
      output: pageEngagementOutput,
      namespace: 'meta',
      description:
        'Read engagement metadata and recent posts for an accessible Facebook Page. Uses pages_read_engagement after verifying the Page belongs to the connected user.',
      input: z.object({
        page_id: z.string().regex(/^\d+$/),
        post_limit: z.number().int().positive().max(100).default(25),
      }),
      annotations: { readOnly: true, openWorld: false },
      async handler(input) {
        return provider.pageEngagement(input);
      },
    }),
    defineTool({
      name: 'meta_api_read',
      output: apiReadOutput,
      namespace: 'meta',
      description:
        'Read any Meta Marketing API v25 ad-account edge with fields and string query parameters, following pagination.',
      input: z.object({
        account_id: z.string(),
        edge: z.string().min(2).describe('Ad-account edge such as campaigns, adsets, ads, adcreatives, customaudiences, or pixels'),
        fields: z.array(z.string()).optional(),
        params: z.record(z.string(), z.string()).optional(),
        limit: z.number().int().positive().max(5000).default(200),
        paged: z.boolean().default(true).describe('Set false for endpoints that return a single object instead of a data page'),
      }),
      annotations: { readOnly: true, openWorld: false },
      async handler(input) {
        return provider.apiRead(input);
      },
    }),
    defineTool({
      name: 'meta_insights',
      output: insightsOutput,
      namespace: 'meta',
      description:
        'Query the Meta Ads Insights API directly: pick a level (account/campaign/adset/ad), fields ' +
        '(spend, impressions, clicks, actions, action_values, purchase_roas, campaign_name, ...), and a ' +
        'date_preset (last_7d, last_30d, maximum, ...) or explicit time_range. Values come back as strings; ' +
        'spend is whole currency units.',
      input: z.object({
        account_id: z.string().describe('Numeric ad account id, act_ prefix optional'),
        level: z.enum(['account', 'campaign', 'adset', 'ad']).default('campaign'),
        fields: z.array(z.string()).min(1).optional().describe('Defaults to entity IDs and names, account_currency, spend, impressions, and clicks. For custom reports, include a name or breakdown and account_currency for spend.'),
        date_preset: z.string().optional(),
        time_range: z.object({ since: z.string(), until: z.string() }).optional(),
        breakdowns: z.array(z.string()).optional(),
        limit: z.number().int().positive().max(5000).default(200),
      }),
      annotations: { readOnly: true, openWorld: false },
      async handler(input) {
        const rows = await provider.insights(input);
        return { rows, row_count: rows.length, ...(input.breakdowns?.length ? { breakdowns: input.breakdowns } : {}) };
      },
    }),
    guardedWriteTool({
      name: 'meta_create_campaign',
      namespace: 'meta',
      description:
        'Create one campaign in an authorized Meta ad account. Confirm the objective, applicable special ad categories, and any campaign budget. ' +
        'For SKAdNetwork, provide the Meta application ID and store URL in promoted_object. The workspace may require paused creation. This creates the campaign record only.',
      provider: 'meta',
      kind: 'create',
      payload: z.object({
        name: z.string().min(1),
        objective: objectiveSchema.default('OUTCOME_TRAFFIC'),
        status: statusSchema.optional(),
        is_skadnetwork_attribution: z.boolean().optional().describe('iOS SKAdNetwork campaign; requires APP_PROMOTION, the Meta application ID and its store URL at creation'),
        promoted_object: appPromotedObject.optional(),
        special_ad_categories: z.array(specialAdCategorySchema).default([]),
        daily_budget_cents: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Minor currency units (cents for EUR/USD) for a campaign-level CBO budget'),
        is_adset_budget_sharing_enabled: z
          .boolean()
          .optional()
          .describe('For campaigns without a campaign budget: allow eligible ad sets to share up to 20% of their daily budgets; defaults to false'),
      }).superRefine((value, ctx) => {
        if (value.is_skadnetwork_attribution && (value.objective !== 'OUTCOME_APP_PROMOTION' || !value.promoted_object?.object_store_url)) {
          ctx.addIssue({ code: 'custom', path: ['promoted_object'], message: 'SKAdNetwork requires OUTCOME_APP_PROMOTION, promoted_object.application_id and object_store_url at campaign creation' });
        }
        if (value.promoted_object && value.objective !== 'OUTCOME_APP_PROMOTION') {
          ctx.addIssue({ code: 'custom', path: ['objective'], message: 'The typed application binding requires OUTCOME_APP_PROMOTION' });
        }
        if (value.daily_budget_cents !== undefined && value.is_adset_budget_sharing_enabled !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['is_adset_budget_sharing_enabled'],
            message: 'Only set is_adset_budget_sharing_enabled when daily_budget_cents is omitted',
          });
        }
      }),
    }),
    guardedWriteTool({
      name: 'meta_set_campaign_status',
      namespace: 'meta',
      description: 'Activate or pause a Meta campaign.',
      provider: 'meta',
      kind: 'update',
      payload: z.object({ campaign_id: z.string(), status: statusSchema }),
    }),
    guardedWriteTool({
      name: 'meta_set_budget',
      namespace: 'meta',
      description:
        'Change the daily budget of a Meta campaign (CBO) or ad set. Pass the object id that owns the budget. ' +
        'The preview shows the current value and fails clearly when the object has no daily budget.',
      provider: 'meta',
      kind: 'update',
      payload: z.object({
        object_id: z.string().describe('Campaign id (CBO) or ad set id that owns the daily budget'),
        daily_budget_cents: z.number().int().positive().describe('Minor currency units (cents for EUR/USD)'),
      }),
    }),
    guardedWriteTool({
      name: 'meta_create_ad_set',
      namespace: 'meta',
      description:
        'Create an ad set after verifying parent account and app binding. For app promotion pass promoted_object and optional user_os. Omit daily_budget_cents when the campaign ' +
        'uses CBO. Defaults: APP_INSTALLS for explicit app binding, otherwise LINK_CLICKS; IMPRESSIONS billing. With an ad-set budget and no bidding inputs, ' +
        'uses LOWEST_COST_WITHOUT_CAP; otherwise omitted strategy inherits campaign bidding. Bid/cost caps require ' +
        'bid_amount; minimum ROAS requires bid_constraints and VALUE optimization. For EU targeting supply dsa_beneficiary ' +
        'and dsa_payor with the actual advertiser and payer names. Meta validates compatibility before apply.',
      provider: 'meta',
      kind: 'create',
      payload: z.object({
        campaign_id: z.string(),
        name: z.string().min(1),
        countries: z.array(z.string().length(2)).min(1).describe('ISO country codes for geo targeting'),
        promoted_object: adSetAppPromotedObject.optional().describe('Required for an app-promotion parent; the app must match its campaign binding'),
        user_os: z.array(z.string().trim().min(1).max(100)).min(1).max(10).optional().describe('Meta targeting OS strings, for example iOS_ver_14.0_and_above; compatibility is validated by Meta'),
        daily_budget_cents: z.number().int().positive().optional(),
        optimization_goal: z.string().optional(),
        billing_event: z.string().optional(),
        bid_strategy: z.enum(['LOWEST_COST_WITHOUT_CAP', 'LOWEST_COST_WITH_BID_CAP', 'COST_CAP', 'LOWEST_COST_WITH_MIN_ROAS']).optional(),
        bid_amount: z.number().int().positive().optional().describe('Bid or cost cap in account minor currency units, not whole currency units'),
        bid_constraints: z.object({ roas_average_floor: z.number().int().positive().describe('Meta API ROAS floor, scaled by 10000: 15000 means 1.5x') }).optional(),
        dsa_beneficiary: z.string().trim().min(1).optional().describe('Actual person or organization benefiting from the ads; required by Meta for EU targeting'),
        dsa_payor: z.string().trim().min(1).optional().describe('Actual person or organization paying for the ads; may be the same as the beneficiary'),
        start_time: dateTime.optional().describe('ISO 8601 with UTC offset, e.g. 2027-01-10T00:00:00+01:00. Omit to start when active'),
        end_time: dateTime.optional().describe('ISO 8601 with UTC offset. Omit to run without an end date'),
        status: statusSchema.optional(),
      }),
    }),
    guardedWriteTool({
      name: 'meta_set_ad_set_schedule',
      namespace: 'meta',
      description:
        'Change ad set start/end times without changing its status. Meta keeps delivery dates on ad sets, not campaigns. ' +
        'Omitted fields stay unchanged; end_time null removes the end date of an ad set with a daily budget. ' +
        'The start is fixed once the ad set has started.',
      provider: 'meta',
      kind: 'update',
      payload: z.object({
        ad_set_id: z.string().regex(/^\d+$/),
        start_time: dateTime.optional().describe('ISO 8601 with UTC offset, e.g. 2027-01-10T00:00:00+01:00'),
        end_time: dateTime.nullable().optional().describe('ISO 8601 with UTC offset, or null for no end date'),
      }).refine((value) => value.start_time !== undefined || value.end_time !== undefined, 'Provide start_time or end_time'),
    }),
    guardedWriteTool({
      name: 'meta_set_ad_set_status',
      namespace: 'meta',
      description: 'Activate or pause a Meta ad set.',
      provider: 'meta',
      kind: 'update',
      payload: z.object({ ad_set_id: z.string(), status: statusSchema }),
    }),
    guardedWriteTool({
      name: 'meta_set_lifetime_budget',
      namespace: 'meta',
      description: 'Change a campaign or ad set lifetime budget with a current-value lookup and policy delta check.',
      provider: 'meta',
      kind: 'update',
      payload: z.object({
        object_id: z.string(),
        lifetime_budget_cents: z.number().int().positive().describe('Minor currency units'),
      }),
    }),
    guardedWriteTool({
      name: 'meta_api_create',
      namespace: 'meta',
      description:
        'Create an object on any Meta Marketing API v25 ad-account edge using API-shaped fields. Campaign, ad set, and ad status is forced to PAUSED; budget fields are policy-checked.',
      provider: 'meta',
      kind: 'create',
      payload: z.object({
        edge: z.string().min(2),
        fields: z.record(z.string(), z.unknown()),
      }),
    }),
    guardedWriteTool({
      name: 'meta_api_update',
      namespace: 'meta',
      description: 'Update a non-budget Meta Marketing API v25 object after verifying it belongs to the selected ad account.',
      provider: 'meta',
      kind: 'update',
      payload: z.object({
        object_id: z.string(),
        fields: z.record(z.string(), z.unknown()),
      }),
    }),
    guardedWriteTool({
      name: 'meta_api_delete',
      namespace: 'meta',
      description: 'Permanently delete a Meta Marketing API v25 object after verifying ad-account ownership.',
      provider: 'meta',
      kind: 'remove',
      destructive: true,
      payload: z.object({ object_id: z.string() }),
    }),
  ];
}
