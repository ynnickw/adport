import { z } from 'zod';

/**
 * Wire shapes verified 2026-12-22 against the official specifications:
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
  marketplaceBudgetAllocation: z.string().optional(),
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

const predicates = z.array(z.object({ type: z.string(), value: z.string().optional() }));
export const targetSchema = z.object({
  targetId: z.string(), adGroupId: z.string(), campaignId: z.string(), state, expressionType: z.string(),
  expression: predicates, resolvedExpression: predicates.optional(), bid: z.number().optional(), extendedData: extended,
});

/** Campaign-level negatives have no ad group. */
export const negativeKeywordSchema = z.object({
  keywordId: z.string(), adGroupId: z.string().optional(), campaignId: z.string(), keywordText: z.string(), matchType: z.string(), state, extendedData: extended,
});
export const negativeTargetSchema = z.object({
  targetId: z.string(), adGroupId: z.string().optional(), campaignId: z.string(), state, expression: predicates, resolvedExpression: predicates.optional(), extendedData: extended,
});

/** One collection of a 207 multi-status body. Entities and error details are parsed leniently: they never decide the outcome. */
export const bulkOutcomeSchema = z.object({
  success: z.array(z.object({ index: z.number().int().nonnegative() }).loose()).default([]),
  error: z.array(z.object({
    index: z.number().int().nonnegative(),
    errors: z.array(z.object({ errorType: z.string().optional(), errorValue: z.record(z.string(), z.unknown()).optional() }).loose()).default([]),
  })).default([]),
});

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
const NEGATIVE_TYPES = ['ad_group_negative_keywords', 'campaign_negative_keywords', 'ad_group_negative_products', 'campaign_negative_products'] as const;
export const listTargetingSchema = z.object({
  account_id: profileIdSchema,
  type: z.enum(['keywords', 'targets', ...NEGATIVE_TYPES]).default('keywords').describe('targets: product, category and automatic targets.'),
  campaign_id: entityId.optional(), ad_group_id: entityId.optional(), states: listState, limit,
}).strict().refine(input => !input.ad_group_id || !input.type.startsWith('campaign_'), 'Campaign-level negatives have no ad group; filter by campaign_id');

export const ATTRIBUTION_WINDOWS = ['1d', '7d', '14d', '30d'] as const;
export const reportInputSchema = z.object({
  account_id: profileIdSchema,
  report_type: z.enum(['campaigns', 'advertised_products', 'search_terms', 'targeting']).default('campaigns')
    .describe('search_terms: shopper queries with at least one click (65 days of history). targeting: keywords and product targets.'),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD in the profile time zone; required unless report_id is set.'),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD, at most 31 days after start_date.'),
  time_unit: z.enum(['SUMMARY', 'DAILY']).default('SUMMARY'),
  attribution_window: z.enum(ATTRIBUTION_WINDOWS).default('7d').describe('Click attribution window for purchases and sales.'),
  report_id: z.string().regex(/^[A-Za-z0-9-]{1,128}$/).optional().describe('Resume a report that was still generating.'),
  limit: z.number().int().min(1).max(10000).default(1000),
}).strict();

const status = z.enum(['ENABLED', 'PAUSED']);
const createStatus = status.default('PAUSED').describe('ENABLED is coerced to PAUSED unless policy allows live creation.');
const bid = z.number().positive().finite().describe('Bid in account currency units.');
const optionalBid = bid.optional().describe('Bid in account currency units; omit to use the ad group default bid.');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const name = (max: number) => z.string().trim().min(1).max(max);

export const setCampaignStatusSchema = z.object({ campaign_id: entityId, status }).strict();
export const setAdGroupStatusSchema = z.object({ ad_group_id: entityId, status }).strict();
export const setAdStatusSchema = z.object({ ad_id: entityId, status }).strict();
const targetingType = z.enum(['keywords', 'targets']).describe('Which amazon_targeting type the IDs belong to.');
export const setTargetingStatusSchema = z.object({ type: targetingType, ids: z.array(entityId).min(1).max(100), status }).strict();

export const setBudgetSchema = z.object({
  campaign_id: entityId,
  daily_budget: z.number().positive().finite().describe('New daily budget in whole account currency units (e.g. 25.5).'),
}).strict();
export const setAdGroupBidSchema = z.object({ ad_group_id: entityId, default_bid: bid }).strict();
export const setTargetingBidsSchema = z.object({ type: targetingType, bids: z.array(z.object({ id: entityId, bid }).strict()).min(1).max(100) }).strict();

export const createCampaignSchema = z.object({
  // 128 characters for sellers, 116 for vendors (checked against the profile).
  name: name(128),
  targeting_type: z.enum(['MANUAL', 'AUTO']).describe('MANUAL uses keywords or product targets you add; AUTO lets Amazon match products.'),
  daily_budget: z.number().positive().finite().describe('Daily budget in whole account currency units.'),
  start_date: date.optional().describe('YYYY-MM-DD in the profile time zone; defaults to today.'),
  end_date: date.optional(),
  bidding_strategy: z.enum(['LEGACY_FOR_SALES', 'AUTO_FOR_SALES', 'MANUAL']).default('LEGACY_FOR_SALES')
    .describe('LEGACY_FOR_SALES lowers bids only, AUTO_FOR_SALES raises them by up to 100% or lowers them, MANUAL keeps them fixed.'),
  status: createStatus,
}).strict().refine(input => !input.start_date || !input.end_date || input.end_date >= input.start_date, 'end_date must not be before start_date');
export const createAdGroupSchema = z.object({ campaign_id: entityId, name: name(255), default_bid: bid, status: createStatus }).strict();
export const createAdSchema = z.object({
  ad_group_id: entityId,
  sku: z.string().trim().min(1).max(100).optional().describe('Seller profiles: the SKU to advertise.'),
  asin: z.string().regex(/^[A-Z0-9]{10}$/).optional().describe('Vendor and author profiles: the ASIN to advertise.'),
  status: createStatus,
}).strict().refine(input => Boolean(input.sku) !== Boolean(input.asin), 'Provide exactly one of sku or asin');

const words = (text: string) => text.split(/\s+/).length;
export const addKeywordsSchema = z.object({
  ad_group_id: entityId,
  keywords: z.array(z.object({
    text: name(80).refine(text => words(text) <= 10, 'A keyword has at most 10 words'),
    match_type: z.enum(['EXACT', 'PHRASE', 'BROAD']),
    bid: optionalBid,
  }).strict()).min(1).max(100),
  status: createStatus,
}).strict();

export const TARGET_PREDICATES = ['ASIN_SAME_AS', 'ASIN_EXPANDED_FROM', 'ASIN_CATEGORY_SAME_AS', 'ASIN_BRAND_SAME_AS', 'ASIN_PRICE_LESS_THAN', 'ASIN_PRICE_BETWEEN', 'ASIN_PRICE_GREATER_THAN',
  'ASIN_REVIEW_RATING_LESS_THAN', 'ASIN_REVIEW_RATING_BETWEEN', 'ASIN_REVIEW_RATING_GREATER_THAN', 'ASIN_IS_PRIME_SHIPPING_ELIGIBLE', 'ASIN_AGE_RANGE_SAME_AS', 'ASIN_GENRE_SAME_AS', 'KEYWORD_GROUP_SAME_AS'] as const;
const asinPredicate = (predicate: { type: string; value?: string }) => !['ASIN_SAME_AS', 'ASIN_EXPANDED_FROM'].includes(predicate.type) || /^[A-Z0-9]{10}$/.test(predicate.value ?? '');
export const addTargetsSchema = z.object({
  ad_group_id: entityId,
  targets: z.array(z.object({
    expression: z.array(z.object({ type: z.enum(TARGET_PREDICATES), value: z.string().trim().min(1).max(200).optional() }).strict()
      .refine(asinPredicate, 'ASIN predicates need a 10-character ASIN value')).min(1).max(10)
      .describe('Predicates that must all match, e.g. [{"type":"ASIN_SAME_AS","value":"B0XXXXXXXX"}], or a category ID refined by brand, price or rating.'),
    bid: optionalBid,
  }).strict()).min(1).max(100),
  status: createStatus,
}).strict();

export const addNegativesSchema = z.object({
  campaign_id: entityId.optional(),
  ad_group_id: entityId.optional(),
  keywords: z.array(z.object({ text: name(80), match_type: z.enum(['EXACT', 'PHRASE']) }).strict()
    .refine(keyword => words(keyword.text) <= (keyword.match_type === 'EXACT' ? 10 : 4), 'A negative keyword has at most 10 words (EXACT) or 4 words (PHRASE)')).min(1).max(100).optional(),
  products: z.array(z.object({ type: z.enum(['ASIN_SAME_AS', 'ASIN_BRAND_SAME_AS']), value: z.string().trim().min(1).max(100).describe('ASIN or Amazon brand ID.') }).strict()
    .refine(asinPredicate, 'ASIN_SAME_AS needs a 10-character ASIN value')).min(1).max(100).optional(),
}).strict()
  .refine(input => Boolean(input.campaign_id) !== Boolean(input.ad_group_id), 'Provide exactly one of campaign_id or ad_group_id')
  .refine(input => Boolean(input.keywords) !== Boolean(input.products), 'Provide exactly one of keywords or products');
export const removeNegativesSchema = z.object({ type: z.enum(NEGATIVE_TYPES), ids: z.array(entityId).min(1).max(100).describe('keywordId or targetId values from amazon_targeting.') }).strict();
