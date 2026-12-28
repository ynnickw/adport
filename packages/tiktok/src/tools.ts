import { defineTool, guardedWriteTool, type AnyToolDefinition } from '@adport/core';
import { z } from 'zod';
import type { TikTokAdsProvider } from './provider.js';
import { tiktokCreativeTools } from './creative-tools.js';
import { tiktokAudienceTools } from './audiences.js';
import { tiktokCustomAudienceTools } from './custom-audience-tools.js';
import { tiktokAudienceAuthoringTools } from './audience-authoring-tools.js';
import { tiktokAudienceSharingTools } from './audience-sharing-tools.js';
import { tiktokEventTools } from './events.js';
import { tiktokHistoryTools } from './history.js';
import { tiktokMeasurementTools } from './measurement.js';
import { tiktokAutomatedRuleTools } from './automated-rules.js';
import { tiktokCatalogTools } from './catalog-tools.js';
import { usesSmartPlus } from './smart-plus.js';

const OBJECTIVES = [
  'REACH',
  'TRAFFIC',
  'VIDEO_VIEWS',
  'LEAD_GENERATION',
  'ENGAGEMENT',
  'APP_PROMOTION',
  'WEB_CONVERSIONS',
] as const;

const operationStatusSchema = z.enum(['ENABLE', 'DISABLE']);

export function tiktokTools(provider: TikTokAdsProvider, options: { catalogAccessManagement?: boolean } = {}): AnyToolDefinition[] {
  return [
    ...tiktokCreativeTools(provider),
    ...tiktokAudienceTools(provider),
    ...tiktokCustomAudienceTools(provider),
    ...tiktokAudienceAuthoringTools(provider),
    ...tiktokAudienceSharingTools(provider),
    ...tiktokMeasurementTools(provider),
    ...tiktokEventTools(provider),
    ...tiktokHistoryTools(provider),
    ...tiktokAutomatedRuleTools(provider),
    ...tiktokCatalogTools(provider, options.catalogAccessManagement),
    defineTool({
      name: 'tiktok_api_read',
      namespace: 'tiktok',
      description: 'Call any documented TikTok Business API v1.3 GET endpoint with advertiser scoping and API-shaped parameters.',
      input: z.object({
        account_id: z.string(),
        path: z.string().min(3).describe('Relative endpoint, e.g. adgroup/get, ad/get, creative/report/get'),
        params: z.record(z.string(), z.unknown()).optional(),
      }),
      annotations: { readOnly: true },
      async handler(input) {
        return provider.apiRead(input);
      },
    }),
    defineTool({
      name: 'tiktok_campaigns',
      namespace: 'tiktok',
      description: 'List TikTok campaigns (id, name, operation_status ENABLE/DISABLE, budget, budget_mode, objective).',
      input: z.object({
        account_id: z.string().describe('Advertiser id'),
        campaign_ids: z.array(z.string()).optional(),
        page: z.number().int().positive().default(1),
        page_size: z.number().int().positive().max(1000).default(100),
      }),
      annotations: { readOnly: true },
      async handler(input) {
        return provider.campaigns(input);
      },
    }),
    defineTool({
      name: 'tiktok_report',
      namespace: 'tiktok',
      description:
        'Raw TikTok synchronous reporting (report/integrated). Metric values come back as strings; ' +
        'note total_complete_payment_rate is total purchase VALUE (misleading name), complete_payment_roas is purchase ROAS.',
      input: z.object({
        account_id: z.string(),
        data_level: z.enum(['AUCTION_ADVERTISER', 'AUCTION_CAMPAIGN', 'AUCTION_ADGROUP', 'AUCTION_AD']).default('AUCTION_CAMPAIGN'),
        dimensions: z.array(z.string()).min(1).default(['campaign_id']),
        metrics: z.array(z.string()).min(1).default(['spend', 'impressions', 'clicks', 'conversion']),
        start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        page: z.number().int().positive().default(1),
        page_size: z.number().int().positive().max(1000).default(200),
      }),
      annotations: { readOnly: true },
      async handler(input) {
        const report = await provider.rawReport(input);
        return { ...report, row_count: report.rows.length };
      },
    }),
    guardedWriteTool({
      name: 'tiktok_create_campaign',
      namespace: 'tiktok',
      description:
        'Create a TikTok campaign. Budget is a float in whole account-currency units (min ~20 USD-equivalent for ' +
        'DAY/TOTAL modes). Sales, app and lead campaigns are created as Upgraded Smart+, the only kind TikTok accepts for them from 2027. ' +
        'TikTok has no server-side dry run. The preview is a client-side diff.',
      provider: 'tiktok',
      kind: 'create',
      payload: z.object({
        campaign_name: z.string().min(1).max(512),
        objective_type: z.enum(OBJECTIVES).default('TRAFFIC').describe('WEB_CONVERSIONS is sales on a website, with catalog_enabled for product sales'),
        app_promotion_type: z.enum(['APP_INSTALL', 'APP_RETARGETING']).optional().describe('Required for APP_PROMOTION'),
        catalog_enabled: z.boolean().optional().describe('WEB_CONVERSIONS with products from an e-commerce catalog'),
        budget_mode: z.enum(['BUDGET_MODE_DAY', 'BUDGET_MODE_TOTAL', 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET', 'BUDGET_MODE_INFINITE']).default('BUDGET_MODE_DAY'),
        budget: z.number().positive().optional().describe('Whole currency units (float), required unless BUDGET_MODE_INFINITE'),
        budget_optimize_on: z.boolean().optional().describe('Sales, app and lead campaigns: true shares the campaign budget across ad groups, which then have none of their own. Default false'),
        operation_status: operationStatusSchema.optional(),
      })
        .refine(value => (value.objective_type === 'APP_PROMOTION') === Boolean(value.app_promotion_type), 'app_promotion_type is required for APP_PROMOTION and only valid there')
        .refine(value => !value.catalog_enabled || value.objective_type === 'WEB_CONVERSIONS', 'catalog_enabled needs WEB_CONVERSIONS')
        .refine(value => !value.budget_optimize_on || (usesSmartPlus(value.objective_type) && value.budget_mode !== 'BUDGET_MODE_INFINITE'), 'budget_optimize_on needs a sales, app or lead campaign with a budget')
        .refine(value => value.budget_mode !== 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET' || value.budget_optimize_on, 'A dynamic daily campaign budget needs budget_optimize_on'),
    }),
    guardedWriteTool({
      name: 'tiktok_set_campaign_status',
      namespace: 'tiktok',
      description: 'Enable or pause (DISABLE) up to 20 TikTok campaigns.',
      provider: 'tiktok',
      kind: 'update',
      payload: z.object({
        campaign_ids: z.array(z.string()).min(1).max(20),
        operation_status: operationStatusSchema,
      }),
    }),
    guardedWriteTool({
      name: 'tiktok_set_budget',
      namespace: 'tiktok',
      description:
        "Change a TikTok campaign's budget (whole currency units). TikTok rejects new budgets below 105% of current spend.",
      provider: 'tiktok',
      kind: 'update',
      payload: z.object({
        campaign_id: z.string(),
        budget: z.number().positive(),
      }),
    }),
    guardedWriteTool({
      name: 'tiktok_api_create',
      namespace: 'tiktok',
      description:
        'Create through any documented TikTok Business API v1.3 /create endpoint. The advertiser is forced to account_id, campaign creation is paused, and budget fields are policy-checked.',
      provider: 'tiktok',
      kind: 'create',
      payload: z.object({ path: z.string().min(3), body: z.record(z.string(), z.unknown()) }),
    }),
    guardedWriteTool({
      name: 'tiktok_api_update',
      namespace: 'tiktok',
      description: 'Update non-budget/non-bid fields through any documented TikTok Business API v1.3 /update endpoint. Monetary and target-ROAS edits require typed tools.',
      provider: 'tiktok',
      kind: 'update',
      payload: z.object({ path: z.string().min(3), body: z.record(z.string(), z.unknown()) }),
    }),
    guardedWriteTool({
      name: 'tiktok_api_delete',
      namespace: 'tiktok',
      description: 'Permanently delete through any documented TikTok Business API v1.3 /delete endpoint.',
      provider: 'tiktok',
      kind: 'remove',
      destructive: true,
      payload: z.object({ path: z.string().min(3), body: z.record(z.string(), z.unknown()) }),
    }),
  ];
}
