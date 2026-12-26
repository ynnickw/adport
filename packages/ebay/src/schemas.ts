import { entityName } from '@adport/core';
import { z } from 'zod';

// Marketing API v1 (OpenAPI contract v1.23.2) and Account API v1 (v1.9.3) shapes, verified 2026-12 against
// https://developer.ebay.com/api-docs/master/sell/marketing/openapi/3/sell_marketing_v1_oas3.json and
// https://developer.ebay.com/api-docs/master/sell/account/openapi/3/sell_account_v1_oas3.json.

/** Marketplaces where eBay supports Promoted Listings (pl-supported-categories, pl-reports timezone table). */
export const EBAY_MARKETPLACES = {
  EBAY_US: { name: 'eBay US', currency: 'USD', timezone: 'America/Los_Angeles' },
  EBAY_GB: { name: 'eBay UK', currency: 'GBP', timezone: 'Europe/London' },
  EBAY_DE: { name: 'eBay Germany', currency: 'EUR', timezone: 'Europe/Berlin' },
  EBAY_AU: { name: 'eBay Australia', currency: 'AUD', timezone: 'Australia/Sydney' },
  EBAY_FR: { name: 'eBay France', currency: 'EUR', timezone: 'Europe/Paris' },
  EBAY_IT: { name: 'eBay Italy', currency: 'EUR', timezone: 'Europe/Rome' },
  EBAY_ES: { name: 'eBay Spain', currency: 'EUR', timezone: 'Europe/Madrid' },
  EBAY_CA: { name: 'eBay Canada', currency: 'CAD', timezone: 'America/Toronto' },
} as const;
export type EbayMarketplace = keyof typeof EBAY_MARKETPLACES;
export const ebayMarketplace = z.enum(Object.keys(EBAY_MARKETPLACES) as [EbayMarketplace, ...EbayMarketplace[]])
  .describe('Marketplace ID such as EBAY_US; Adport uses it as the account ID');
export const ebayId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** AdvertisingProgramEnum: General (cost per sale), Priority (cost per click), Offsite. */
export const PROGRAMS = { PROMOTED_LISTINGS_STANDARD: 'General (cost per sale)', PROMOTED_LISTINGS_ADVANCED: 'Priority (cost per click)', OFFSITE_ADS: 'Offsite' } as const;
export const eligibilitySchema = z.looseObject({
  advertisingEligibility: z.array(z.looseObject({
    programType: z.string(),
    status: z.string(),
    reason: z.string().optional(),
  })).optional(),
});

const amount = z.looseObject({ currency: z.string().regex(/^[A-Z]{3}$/), value: z.string() });
export const campaignSchema = z.looseObject({
  campaignId: ebayId,
  campaignName: z.string().nullish(),
  campaignStatus: z.string(),
  marketplaceId: z.string(),
  fundingStrategy: z.looseObject({
    fundingModel: z.string(),
    bidPercentage: z.string().nullish(),
    adRateStrategy: z.string().nullish(),
    biddingStrategy: z.string().nullish(),
  }),
  budget: z.looseObject({ daily: z.looseObject({ amount: amount.nullish(), budgetStatus: z.string().nullish() }).nullish() }).nullish(),
  campaignCriterion: z.looseObject({}).nullish(),
  campaignTargetingType: z.string().nullish(),
  channels: z.array(z.string()).nullish(),
  startDate: z.string().nullish(),
  endDate: z.string().nullish(),
});
export type EbayCampaign = z.infer<typeof campaignSchema>;
export const campaignPageSchema = z.looseObject({
  campaigns: z.array(campaignSchema).optional(),
  total: z.number().int().nonnegative().optional(),
  offset: z.number().int().nonnegative().optional(),
  next: z.string().optional(),
});

export const adSchema = z.looseObject({
  adId: ebayId,
  listingId: z.string().nullish(),
  bidPercentage: z.string().nullish(),
  adStatus: z.string().nullish(),
  adGroupId: z.string().nullish(),
  inventoryReferenceId: z.string().nullish(),
  inventoryReferenceType: z.string().nullish(),
});
export const adPageSchema = z.looseObject({
  ads: z.array(adSchema).optional(),
  total: z.number().int().nonnegative().optional(),
  offset: z.number().int().nonnegative().optional(),
  next: z.string().optional(),
});

/** BulkAdUpdateStatusResponse: each ad has its own status code, also inside a 200 or 207 answer. */
export const adStatusResponseSchema = z.looseObject({
  responses: z.array(z.looseObject({
    adId: z.string().nullish(), statusCode: z.number().int(),
    errors: z.array(z.looseObject({ errorId: z.number().nullish() })).nullish(),
  })),
});

export const reportTaskSchema = z.looseObject({
  reportTaskId: z.string().optional(),
  reportTaskStatus: z.string(),
  reportTaskStatusMessage: z.string().nullish(),
  reportId: z.string().nullish(),
});

/** Bid percentage (ad rate): 2.0–100.0 with one decimal place, sent as a string. Never a currency amount. */
export const bidPercentage = z.number().min(2).max(100)
  .refine(value => Math.abs(value * 10 - Math.round(value * 10)) < 1e-9, 'Use at most one decimal place (e.g. 5.5)')
  .describe('General campaign ad rate in percent of the sale price, 2.0–100.0, one decimal');
/** Daily budgets are sent in currency units with two decimals; micros must land on whole cents. */
export const budgetMicros = z.number().int().min(10_000).max(1_000_000_000_000)
  .refine(value => value % 10_000 === 0, 'Use whole cents (multiples of 10,000 micros)');

export const listCampaignsSchema = z.object({
  account_id: ebayMarketplace,
  status: z.enum(['RUNNING', 'PAUSED', 'ENDED', 'SCHEDULED', 'PENDING', 'SYSTEM_PAUSED', 'ENDING_SOON', 'DRAFT']).optional(),
  funding_model: z.enum(['COST_PER_SALE', 'COST_PER_CLICK']).optional(),
}).strict();
export const listAdsSchema = z.object({
  account_id: ebayMarketplace,
  campaign_id: ebayId,
  limit: z.number().int().min(1).max(5000).default(500),
}).strict();
export const eligibilityInputSchema = z.object({ account_id: ebayMarketplace }).strict();
export const setCampaignStatusSchema = z.object({ campaign_id: ebayId, status: z.enum(['active', 'paused']) });
export const setAdStatusSchema = z.object({ campaign_id: ebayId, ad_id: ebayId, status: z.enum(['active', 'paused']) });
export const campaignIdSchema = z.object({ campaign_id: ebayId });
export const renameCampaignSchema = z.object({ campaign_id: ebayId, name: entityName(80).refine(value => !/[<>]/.test(value), 'eBay does not allow < or > in a campaign name') });
const time = z.iso.datetime({ offset: true });
export const setCampaignScheduleSchema = z.object({ campaign_id: ebayId, start_time: time.optional(), end_time: time.nullable().optional() })
  .refine(v => v.start_time !== undefined || v.end_time !== undefined, 'Provide start_time or end_time');
export const setBudgetSchema = z.object({ campaign_id: ebayId, budget_micros: budgetMicros.describe('New daily budget in micros of the marketplace currency (whole cents)') });
export const setAdRateSchema = z.object({ campaign_id: ebayId, bid_percentage: bidPercentage });
