import { asRecord as record, entityName, unixSeconds, type WritePlan } from '@adport/core';
import { z } from 'zod';

export type PinterestPlan = WritePlan & { resultDetails?(): unknown; resultWarnings?(): string[] };

// Pinterest's official OpenAPI 5.28.0, reviewed 2026-08-31.
export const pinterestId = z.string().regex(/^\d+$/).max(18);
export const entityStatus = z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED', 'DRAFT', 'DELETED_DRAFT']);
const micros = z.number().int().nonnegative().safe();
export const accountSchema = z.looseObject({ id: pinterestId, name: z.string().optional(), currency: z.string().optional() });
export const entitySchema = z.looseObject({ id: pinterestId, ad_account_id: pinterestId, name: z.string().nullable().optional(), status: entityStatus.optional() });
export const campaignSchema = entitySchema.extend({
  daily_spend_cap: micros.nullable().optional(), lifetime_spend_cap: micros.nullable().optional(),
  start_time: z.number().nullable().optional(), end_time: z.number().nullable().optional(),
  is_campaign_budget_optimization: z.boolean().nullable().optional(),
  is_flexible_daily_budgets: z.boolean().nullable().optional(),
});
export const batchResponseSchema = z.object({ items: z.array(z.object({
  data: campaignSchema.partial().nullish(), exceptions: z.unknown().optional(),
})) });
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const isSet = (value: unknown) => value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && !value.length) && !(typeof value === 'object' && !Object.keys(value).length);
/** Pinterest returns unset fields as null, also inside objects, but does not take null for all of them. */
export const pruned = (value: unknown): unknown => Array.isArray(value) ? value.map(pruned) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, pruned(item)] as const).filter(([, item]) => isSet(item))) : value;
/** A failed batch item has its `exceptions` as a list, or for ads as one object. */
export const refusalText = (exceptions: unknown) => [exceptions ?? []].flat().flatMap(item => typeof item === 'string' ? [item] : [record(item).message, ...list(record(item).error_messages)]).filter(text => typeof text === 'string' && text).join(' ').slice(0, 500);
export const createCampaignSchema = z.object({
  name: z.string().trim().min(1).max(255),
  objective_type: z.enum(['AWARENESS', 'CONSIDERATION', 'WEB_CONVERSION', 'CATALOG_SALES', 'VIDEO_COMPLETION', 'APP_INSTALL', 'SALES', 'LEADS', 'CTV_CONSIDERATION']),
  status: z.enum(['PAUSED', 'ACTIVE']).default('PAUSED'),
  budget_type: z.enum(['DAILY', 'LIFETIME']).default('DAILY'),
  daily_budget_mode: z.enum(['FIXED', 'AVERAGE']).default('FIXED'),
  acknowledge_variable_daily_spend: z.literal(true).optional(),
  budget_micros: micros.positive(),
  start_time: unixSeconds.optional(),
  end_time: unixSeconds.optional(),
  app_id: z.string().min(1).optional(), app_platform: z.enum(['IOS', 'ANDROID']).optional(),
}).superRefine((value, ctx) => {
  if (value.daily_budget_mode === 'AVERAGE' && (value.budget_type !== 'DAILY' || !value.acknowledge_variable_daily_spend)) ctx.addIssue({ code: 'custom', path: ['daily_budget_mode'], message: 'AVERAGE requires DAILY and acknowledge_variable_daily_spend: true.' });
  if (value.budget_type === 'LIFETIME' && !value.end_time) ctx.addIssue({ code: 'custom', path: ['end_time'], message: 'Lifetime campaign budgets require an end time.' });
  if (value.start_time && value.end_time && value.end_time <= value.start_time) ctx.addIssue({ code: 'custom', path: ['end_time'], message: 'End time must be after start time.' });
  if (value.objective_type === 'APP_INSTALL' && (!value.app_id || !value.app_platform)) ctx.addIssue({ code: 'custom', path: ['app_id'], message: 'APP_INSTALL requires app_id and app_platform and Pinterest beta access.' });
});
export const setStatusSchema = z.object({ campaign_id: pinterestId, status: z.enum(['PAUSED', 'ACTIVE']) });
export const renameCampaignSchema = z.object({ campaign_id: pinterestId, name: entityName(1000) });
export const setScheduleSchema = z.object({
  campaign_id: pinterestId, start_time: unixSeconds.optional(), end_time: unixSeconds.optional(),
}).refine(value => value.start_time !== undefined || value.end_time !== undefined, 'Provide start_time or end_time');
export const setBudgetSchema = z.object({ campaign_id: pinterestId, budget_micros: micros.positive() });
