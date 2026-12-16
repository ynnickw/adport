import { z } from 'zod';

/**
 * Wire shapes verified 2026-12 against the official specifications:
 * Profiles https://advertising.amazon.com/API/docs/en-us/reference/2/profiles,
 * Sponsored Products 3.0 https://advertising.amazon.com/API/docs/en-us/sponsored-products/3-0/openapi/prod
 * and reporting v3 https://advertising.amazon.com/API/docs/en-us/offline-report-prod-3p.
 */
export const profileIdSchema = z.string().regex(/^\d{1,20}$/, 'Use the numeric Amazon Ads profile ID returned by accounts_list.');
export const entityId = z.string().regex(/^\d{1,20}$/, 'Use a numeric Amazon Ads entity ID.');

export const profileSchema = z.object({
  profileId: z.string(),
  countryCode: z.string(),
  currencyCode: z.string(),
  timezone: z.string(),
  dailyBudget: z.number().optional(),
  accountInfo: z.object({
    marketplaceStringId: z.string(),
    id: z.string(),
    type: z.string(),
    name: z.string().optional(),
    subType: z.string().optional(),
    validPaymentMethod: z.boolean().optional(),
  }),
});
export type AmazonProfile = z.infer<typeof profileSchema>;

const state = z.string();
const extended = z.object({ servingStatus: z.string().optional() }).loose().optional();

export const campaignSchema = z.object({
  campaignId: z.string(),
  name: z.string(),
  state,
  targetingType: z.string().optional(),
  budget: z.object({ budget: z.number(), budgetType: z.string(), effectiveBudget: z.number().optional() }).optional(),
  startDate: z.string().optional(),
  endDate: z.string().nullable().optional(),
  portfolioId: z.string().optional(),
  dynamicBidding: z.object({ strategy: z.string().optional() }).loose().optional(),
  extendedData: extended,
});
export type AmazonCampaign = z.infer<typeof campaignSchema>;

export const adGroupSchema = z.object({
  adGroupId: z.string(), campaignId: z.string(), name: z.string(), state, defaultBid: z.number(), extendedData: extended,
});

export const productAdSchema = z.object({
  adId: z.string(), adGroupId: z.string(), campaignId: z.string(), state,
  asin: z.string().optional(), sku: z.string().optional(), customText: z.string().optional(), extendedData: extended,
});

export const keywordSchema = z.object({
  keywordId: z.string(), adGroupId: z.string(), campaignId: z.string(), keywordText: z.string(), matchType: z.string(), state,
  bid: z.number().optional(), extendedData: extended,
});
export type AmazonKeyword = z.infer<typeof keywordSchema>;

/** One entry of a 207 multi-status body; `errorValue` holds one typed error object. */
const mutationErrorSchema = z.object({
  errorType: z.string(),
  errorValue: z.record(z.string(), z.object({ reason: z.string().optional(), message: z.string().optional() }).loose()),
}).loose();
export function bulkResponseSchema<T>(collection: 'campaigns' | 'keywords', entityKey: 'campaign' | 'keyword', idKey: 'campaignId' | 'keywordId', entity: z.ZodType<T>) {
  return z.object({
    [collection]: z.object({
      success: z.array(z.object({ index: z.number().int().nonnegative(), [idKey]: z.string().optional(), [entityKey]: entity.optional() })).default([]),
      error: z.array(z.object({ index: z.number().int().nonnegative(), errors: z.array(mutationErrorSchema).default([]) })).default([]),
    }),
  });
}
export type MutationError = z.infer<typeof mutationErrorSchema>;

export const reportStatusSchema = z.object({
  reportId: z.string(),
  status: z.enum(['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED']),
  startDate: z.string(),
  endDate: z.string(),
  url: z.string().nullable().optional(),
  urlExpiresAt: z.string().nullable().optional(),
  failureReason: z.string().nullable().optional(),
  fileSize: z.number().nullable().optional(),
  configuration: z.object({ reportTypeId: z.string(), timeUnit: z.string(), groupBy: z.array(z.string()) }).loose(),
});
export type AmazonReportStatus = z.infer<typeof reportStatusSchema>;

/** Report rows: numbers stay numbers, IDs are strings (see parseAmazonJson), absent or null means unavailable. */
export const reportRowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
export type AmazonReportRow = z.infer<typeof reportRowSchema>;

// ── Tool inputs ─────────────────────────────────────────────────────────────

const listState = z.array(z.enum(['ENABLED', 'PAUSED', 'ARCHIVED'])).min(1).max(3).optional().describe('Filter by state; omit for all states.');
const limit = z.number().int().min(1).max(5000).default(500);

export const listCampaignsSchema = z.object({ account_id: profileIdSchema, states: listState, limit }).strict();
export const listAdGroupsSchema = z.object({ account_id: profileIdSchema, campaign_id: entityId.optional(), states: listState, limit }).strict();
export const listProductAdsSchema = z.object({ account_id: profileIdSchema, campaign_id: entityId.optional(), ad_group_id: entityId.optional(), states: listState, limit }).strict();
export const listKeywordsSchema = z.object({ account_id: profileIdSchema, campaign_id: entityId.optional(), ad_group_id: entityId.optional(), states: listState, limit }).strict();

export const ATTRIBUTION_WINDOWS = ['1d', '7d', '14d', '30d'] as const;
export const reportInputSchema = z.object({
  account_id: profileIdSchema,
  report_type: z.enum(['campaigns', 'advertised_products']).default('campaigns'),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD in the profile time zone; required unless report_id is set.'),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD, at most 31 days after start_date.'),
  time_unit: z.enum(['SUMMARY', 'DAILY']).default('SUMMARY'),
  attribution_window: z.enum(ATTRIBUTION_WINDOWS).default('7d').describe('Click attribution window for purchases and sales.'),
  report_id: z.string().regex(/^[A-Za-z0-9-]{1,128}$/).optional().describe('Resume a report that was still generating.'),
  limit: z.number().int().min(1).max(10000).default(1000),
}).strict();

export const setCampaignStatusSchema = z.object({
  campaign_id: entityId,
  status: z.enum(['ENABLED', 'PAUSED']),
}).strict();

export const setBudgetSchema = z.object({
  campaign_id: entityId,
  daily_budget: z.number().positive().finite().describe('New daily budget in whole account currency units (e.g. 25.5).'),
}).strict();

export const setKeywordBidsSchema = z.object({
  keywords: z.array(z.object({
    keyword_id: entityId,
    bid: z.number().positive().finite().describe('Manual bid in account currency units.'),
  }).strict()).min(1).max(100),
}).strict();
