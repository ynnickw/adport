import { parsePlanId, PLAN_IDS } from '../billing/plan-ids';
import { z } from 'zod';
import { ANALYTICS_PAGES } from './analytics-pages';
import { CLOUD_PROVIDERS } from '../types';
import { PLAN_LIMIT_KINDS, UPGRADE_PLAN_IDS } from '../billing/plan-limit';

const provider = z.enum(CLOUD_PROVIDERS);
const plan = z.preprocess(parsePlanId, z.enum(PLAN_IDS));
const limitKind = z.enum(PLAN_LIMIT_KINDS);
const upgradePlan = z.preprocess(parsePlanId, z.enum(UPGRADE_PLAN_IDS));
const paywallSource = z.enum(['limit_modal', 'compare_modal', 'billing_page']);
export const paywallShownSchema = z.object({ event: z.literal('paywall_shown'), limit_kind: limitKind, recommended_plan: upgradePlan, source: paywallSource }).strict();
export const upgradeClickedSchema = z.object({ event: z.literal('upgrade_clicked'), limit_kind: limitKind.optional(), target_plan: upgradePlan,
  source: paywallSource, interval: z.enum(['monthly', 'annual']), action: z.enum(['checkout', 'change_plan', 'share', 'contact']) }).strict();
const chooserSchema = z.object({ event: z.literal('provider_chooser_opened'), surface: z.enum(['onboarding', 'advertising', 'analytics']) }).strict();
const pickerSchema = z.object({ event: z.literal('account_picker_progress'), provider, stage: z.enum(['discovered', 'empty', 'selected', 'limit']) }).strict();
export const billingInteractionSchema = z.discriminatedUnion('event', [paywallShownSchema, upgradeClickedSchema, chooserSchema, pickerSchema]);
export type BillingInteraction = z.infer<typeof billingInteractionSchema>;
export type UpgradeClickedEvent = z.infer<typeof upgradeClickedSchema>;
export const productEventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('analytics_enabled') }).strict(),
  z.object({ event: z.literal('dashboard_viewed'), page: z.enum(ANALYTICS_PAGES) }).strict(),
  z.object({ event: z.literal('onboarding_progressed'), step: z.enum(['welcome', 'connect', 'accounts', 'agent', 'complete']), complete: z.boolean(), skipped: z.boolean().optional(), setup_kind: z.enum(['first_project', 'new_project']).optional(), agent: z.enum(['chatgpt', 'codex', 'claude-code', 'claude', 'cursor', 'mcp']).optional() }).strict(),
  z.object({ event: z.literal('provider_connection_started'), provider }).strict(),
  z.object({ event: z.literal('provider_connection_verified'), provider }).strict(),
  z.object({ event: z.literal('provider_connection_failed'), provider, stage: z.enum(['authorization', 'verification']) }).strict(),
  z.object({ event: z.literal('account_access_changed'), provider, enabled: z.boolean() }).strict(),
  z.object({ event: z.literal('agent_connected'), agent: z.enum(['chatgpt', 'codex', 'claude', 'cursor', 'other']) }).strict(),
  z.object({ event: z.literal('tool_completed'), has_rows: z.boolean().optional(), category: z.enum(['report', 'audit', 'read', 'write_preview', 'write_apply']), surface: z.enum(['dashboard', 'mcp', 'api']) }).strict(),
  z.object({ event: z.literal('tool_failed'), category: z.enum(['report', 'audit', 'read', 'write_preview', 'write_apply']), surface: z.enum(['dashboard', 'mcp', 'api']), reason: z.enum(['policy', 'invalid_input', 'provider', 'other']) }).strict(),
  z.object({ event: z.literal('organization_created') }).strict(),
  z.object({ event: z.literal('project_created') }).strict(),
  chooserSchema, pickerSchema,
  z.object({ event: z.literal('account_selection_saved'), provider, enabled: z.boolean() }).strict(),
  paywallShownSchema,
  z.object({ event: z.literal('plan_limit_reached'), limit_kind: limitKind, recommended_plan: upgradePlan, surface: z.enum(['dashboard', 'mcp', 'api']) }).strict(),
  upgradeClickedSchema,
  z.object({ event: z.literal('checkout_started'), target_plan: plan, interval: z.enum(['monthly', 'annual']) }).strict(),
  z.object({ event: z.literal('subscription_status_changed'), subscription_status: z.enum(['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'canceled', 'paused', 'incomplete_expired']), target_plan: plan }).strict(),
]);
export type ProductEvent = z.infer<typeof productEventSchema>;
