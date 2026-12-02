import { z } from 'zod';
import { unityOrganizationId } from './client.js';

// Unity Advertiser Public API and Advertising Statistics API v2 contracts,
// verified 2026-12. Source URLs and normalization decisions: docs/providers/unity.md.
export { unityOrganizationId };
/** Campaign, creative and creative-pack public IDs are 24-character lowercase hex strings. */
export const unityCampaignId = z.string().regex(/^[a-f0-9]{24}$/, 'Use the 24-character Unity campaign ID');
/** Unified-platform application IDs are UUIDs; reports also accept legacy 24-hex app IDs. */
export const unityApplicationId = z.string().regex(/^[A-Za-z0-9-]{1,64}$/, 'Use a Unity application ID');
/** Budgets are integer microdollars on the wire; whole cents keep previews exact. */
export const unityBudgetMicros = z.number().int().min(10_000).max(1_000_000_000_000)
  .refine(value => value % 10_000 === 0, 'Use whole cents (multiples of 10,000 micros)');
/** Microdollar amounts are strings "to safely store bigints". */
const microString = z.string().regex(/^\d{1,18}$/);
/** Response IDs are compared to the requested ID; documentation examples are not always hex. */
const responseId = z.string().regex(/^[A-Za-z0-9]{1,64}$/);

export const budgetSchema = z.looseObject({
  campaignLimitType: z.enum(['unlimited', 'total']),
  dailyLimitType: z.enum(['daily', 'countryDaily', 'unlimited']).optional(),
  pacingType: z.string().optional(),
  total: microString,
  daily: microString,
  countryGroupDailyLimits: z.array(z.looseObject({ countries: z.array(z.string()).nullable().optional(), limit: z.string().nullable().optional(), name: z.string().nullable().optional() })).optional(),
});
export type UnityBudget = z.infer<typeof budgetSchema>;

const applicationSummarySchema = z.looseObject({
  id: z.string(), name: z.string().nullable().optional(), store: z.string().nullable().optional(),
  storeId: z.string().nullable().optional(), platform: z.string().nullable().optional(),
});

export const campaignSchema = z.looseObject({
  id: responseId,
  applicationId: z.string(),
  name: z.string(),
  billingType: z.string().nullable().optional(),
  optimizationType: z.string().nullable().optional(),
  paused: z.boolean(),
  forcePausedEnabled: z.boolean().optional(),
  forcePauseReason: z.string().nullable().optional(),
  start: z.string().nullable().optional(),
  end: z.string().nullable().optional(),
  autoStart: z.string().nullable().optional(),
  budget: budgetSchema.optional(),
  application: applicationSummarySchema.optional(),
});
export type UnityCampaign = z.infer<typeof campaignSchema>;

export const pageMetaSchema = z.looseObject({ total: z.number().int().nonnegative(), limit: z.number().int().positive(), offset: z.number().int().nonnegative() });
export const campaignPageSchema = z.looseObject({ items: z.array(campaignSchema), meta: pageMetaSchema });

export const applicationSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  platform: z.string().nullable().optional(),
  store: z.string().nullable().optional(),
  storeId: z.string().nullable().optional(),
  campaignSetId: z.string().nullable().optional(),
  advertiserGameId: z.number().nullable().optional(),
});
export type UnityApplication = z.infer<typeof applicationSchema>;

export const campaignUpdateReceipt = z.looseObject({ id: responseId, paused: z.boolean() });
export const budgetCapReceipt = z.looseObject({ id: responseId, dailyLimitType: z.string(), daily: microString });

/** Numbers in JSON reports; tolerate numeric strings rather than mis-reading them as absent. */
const metric = z.union([z.number().finite(), z.string().trim().regex(/^-?\d+(?:\.\d+)?$/).transform(Number)]).nullable().optional();
const text = z.union([z.string(), z.number()]).transform(String).nullable().optional();
export const statsRowSchema = z.looseObject({
  timestamp: text,
  campaignId: text, campaignName: text,
  appId: text, appName: text, unityAppId: text,
  creativePackId: text, creativePackName: text,
  country: text, platform: text, store: text,
  starts: metric, views: metric, clicks: metric, installs: metric, spend: metric,
});
export type UnityStatsRow = z.infer<typeof statsRowSchema>;
export const statsResponseSchema = z.looseObject({ data: z.array(statsRowSchema) });

export const REPORT_BREAKDOWNS = ['app', 'campaign', 'country', 'creativePack', 'platform', 'store'] as const;
const idList = (item: z.ZodType<string>) => z.array(item).min(1).max(100).refine(ids => new Set(ids).size === ids.length, 'Use unique values');

export const listCampaignsSchema = z.object({
  account_id: unityOrganizationId,
  application_id: unityApplicationId.optional().describe('Only campaigns of this application'),
  status: z.enum(['active', 'paused']).optional(),
  include_budget: z.boolean().default(true).describe('Include daily and total budgets in microdollars (needs the Budgets role)'),
  limit: z.number().int().min(1).max(1000).default(200),
}).strict();
export const listAppsSchema = z.object({ account_id: unityOrganizationId }).strict();
export const reportSchema = z.object({
  account_id: unityOrganizationId,
  start_date: z.iso.date(),
  end_date: z.iso.date().describe('Inclusive; days are UTC'),
  breakdowns: z.array(z.enum(REPORT_BREAKDOWNS)).max(3).refine(values => new Set(values).size === values.length, 'Use unique breakdowns').default(['campaign']),
  scale: z.enum(['summary', 'day', 'week', 'month']).default('summary'),
  campaign_ids: idList(unityCampaignId).optional(),
  application_ids: idList(unityApplicationId).optional(),
  countries: idList(z.string().regex(/^[A-Z]{2}$/)).optional(),
  platforms: idList(z.enum(['ios', 'android'])).optional(),
  limit: z.number().int().min(1).max(10_000).default(1000),
}).strict().refine(input => input.start_date <= input.end_date, 'start_date must not be after end_date');

const campaignTarget = {
  campaign_id: unityCampaignId,
  application_id: unityApplicationId.optional().describe('Skips the campaign lookup when known'),
};
export const setCampaignStatusSchema = z.object({ ...campaignTarget, status: z.enum(['active', 'paused']) });
export const setBudgetSchema = z.object({ ...campaignTarget, daily_budget_micros: unityBudgetMicros.describe('Campaign-level daily budget in microdollars (USD)') });
