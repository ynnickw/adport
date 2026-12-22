import { z } from 'zod';
import { METRICS } from './model.js';
import type { WriteOperation, WritePreview, WriteResult } from './provider.js';

export const ALERT_WINDOWS = ['today', '1_day', '3_days', '7_days', '14_days', '30_days'] as const;
export type AlertWindow = (typeof ALERT_WINDOWS)[number];
/** Totals that only grow during a day, so an incomplete day can still prove a threshold was passed. */
export const TODAY_METRICS = ['spend', 'impressions', 'clicks', 'conversions', 'conversion_value'] as const;
export const REPORT_FREQUENCIES = ['daily', 'weekly', 'monthly'] as const;
export type ReportFrequency = (typeof REPORT_FREQUENCIES)[number];

const name = z.string().trim().min(1).max(120);
const providerId = z.string().regex(/^[a-z0-9_]{1,40}$/);
const nativeId = z.string().trim().min(1).max(200);
const timeZone = z.string().trim().min(1).max(64);
const recipients = z.array(z.email().max(320)).min(1).max(20)
  .describe('Emails of current project members. Defaults to the connected user.');

export const alertSaveSchema = z.object({
  alert_id: z.uuid().optional().describe('Omit to create. Supply to change only the fields you send.'),
  name: name.optional(),
  provider: providerId.optional().describe('Ad platform id, e.g. "google".'),
  ad_account_id: nativeId.optional().describe('Account id from accounts_list.'),
  campaign_id: nativeId.nullable().optional().describe('Omit or null for the whole account.'),
  campaign_name: z.string().trim().min(1).max(300).optional(),
  metric: z.enum(METRICS).optional(),
  condition: z.enum(['above', 'below']).optional(),
  threshold: z.number().finite().nonnegative().max(1e12).optional().describe('Account currency for money, a percentage for ctr, a ratio for roas.'),
  window: z.enum(ALERT_WINDOWS).optional().describe('Completed days, default 7_days. "today" is partial and only supports totals going above a threshold.'),
  conversion_delay_days: z.number().int().min(0).max(14).optional().describe('Most recent completed days to skip while conversions settle. Defaults to 1 for conversion metrics, else 0.'),
  minimum_spend: z.number().finite().nonnegative().max(1e12).nullable().optional().describe('Ignore ratios until this much was spent in the window.'),
  time_zone: timeZone.optional().describe("The ad account's time zone as an IANA name, e.g. \"Europe/Berlin\". Required for a new alert; ask if unknown."),
  recipients: recipients.optional(),
  enabled: z.boolean().optional(),
});
export const alertDeleteSchema = z.object({ alert_id: z.uuid() });

export const scheduledReportSaveSchema = z.object({
  schedule_id: z.uuid().optional().describe('Omit to create. Supply to change only the fields you send.'),
  name: name.optional(),
  frequency: z.enum(REPORT_FREQUENCIES).optional().describe('daily: yesterday. weekly: last 7 complete days. monthly: last calendar month. Each is compared with the period before.'),
  weekday: z.number().int().min(1).max(7).optional().describe('Weekly only. 1 is Monday.'),
  day_of_month: z.number().int().min(1).max(28).optional().describe('Monthly only.'),
  hour: z.number().int().min(0).max(23).optional().describe('Local hour in time_zone. Default 8.'),
  time_zone: timeZone.optional().describe('IANA name for the delivery time and the calendar days. Default UTC.'),
  provider: providerId.nullable().optional().describe('Limit to one account together with ad_account_id. Omit both for every enabled ad account.'),
  ad_account_id: nativeId.nullable().optional(),
  recipients: recipients.optional(),
  enabled: z.boolean().optional(),
});
export const scheduledReportDeleteSchema = z.object({ schedule_id: z.uuid() });

export type AlertSaveInput = z.infer<typeof alertSaveSchema>;
export type ScheduledReportSaveInput = z.infer<typeof scheduledReportSaveSchema>;

const nullableNumber = z.number().nullable(), nullableString = z.string().nullable();
export const alertOutput = z.object({
  id: z.string(), name: z.string(), provider: z.string(), ad_account_id: z.string(),
  campaign_id: nullableString, campaign_name: nullableString,
  metric: z.enum(METRICS), condition: z.enum(['above', 'below']), threshold: z.number(), currency: nullableString,
  window: z.enum(ALERT_WINDOWS), conversion_delay_days: z.number(), minimum_spend: nullableNumber, time_zone: z.string(),
  recipients: z.array(z.string()), enabled: z.boolean(),
  status: z.enum(['pending', 'ok', 'triggered', 'no_data', 'error', 'plan_limit', 'account_unavailable', 'no_recipients', 'paused']),
  status_detail: nullableString, last_value: nullableNumber,
  evaluated_range: z.object({ start: z.string(), end: z.string() }).nullable(),
  last_checked_at: nullableString, triggered_since: nullableString, last_recovered_at: nullableString, next_check_at: nullableString,
});
export type AlertView = z.infer<typeof alertOutput>;

export const scheduledReportOutput = z.object({
  id: z.string(), name: z.string(), frequency: z.enum(REPORT_FREQUENCIES), weekday: nullableNumber, day_of_month: nullableNumber,
  hour: z.number(), time_zone: z.string(), provider: nullableString, ad_account_id: nullableString,
  recipients: z.array(z.string()), enabled: z.boolean(),
  status: z.enum(['pending', 'sent', 'partial', 'error', 'plan_limit', 'account_unavailable', 'no_recipients', 'paused']),
  status_detail: nullableString, last_run_at: nullableString, next_run_at: nullableString,
});
export type ScheduledReportView = z.infer<typeof scheduledReportOutput>;

const limit = z.object({ used: z.number(), max: nullableNumber });
export const alertsOutput = z.object({ alerts: z.array(alertOutput), limit: limit.extend({ check_every_hours: z.number() }), email_ready: z.boolean() });
export const scheduledReportsOutput = z.object({ schedules: z.array(scheduledReportOutput), limit, email_ready: z.boolean() });

/** Hosted project storage for alerts and report schedules. It never reaches an ad account's write surface. */
export interface MonitoringService {
  readonly scopeId: string;
  listAlerts(providers: readonly string[] | null): Promise<z.infer<typeof alertsOutput>>;
  listSchedules(providers: readonly string[] | null): Promise<z.infer<typeof scheduledReportsOutput>>;
  previewWrite(op: WriteOperation, providers: readonly string[] | null): Promise<WritePreview>;
  applyWrite(op: WriteOperation, providers: readonly string[] | null): Promise<WriteResult>;
}
