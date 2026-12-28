import { defineTool, guardedWriteTool, type AnyToolDefinition } from '@adport/core';
import { z } from 'zod';
import type { LinkedInAdsProvider } from './provider.js';
import { linkedinId as id, NON_DISCRIMINATION_NOTICE, NON_POLITICAL_CONSENT, targetingSchema } from './schemas.js';

const micros = z.number().int().positive().safe(), time = z.number().int().positive().safe();
const name = z.string().trim().min(1).refine(value => Buffer.byteLength(value, 'utf8') <= 200, 'Name must fit 200 UTF-8 bytes');
export const groupCreate = z.object({ name, start_time: time, end_time: time.optional(), total_budget_micros: micros.optional(), status: z.enum(['DRAFT', 'ACTIVE']).default('DRAFT'), non_political_consent: z.literal(true).optional().describe(`Required for ACTIVE creation: ${NON_POLITICAL_CONSENT}`) }).refine(v => !v.end_time || v.end_time > v.start_time, 'End must follow start').refine(v => !v.total_budget_micros || Boolean(v.end_time), 'Group total budget requires end_time');
export const metadata = { name: name.optional(), start_time: time.optional(), end_time: time.optional() };
export const updateCampaign = z.object({ campaign_id: id, ...metadata }).refine(v => Object.keys(v).length > 1, 'Provide campaign changes');
const isoTime = z.iso.datetime({ offset: true });
export const setCampaignSchedule = z.object({ campaign_id: id, start_time: isoTime.optional(), end_time: isoTime.optional() }).refine(v => v.start_time !== undefined || v.end_time !== undefined, 'Provide start_time or end_time');
export const updateGroup = z.object({ campaign_group_id: id, ...metadata }).refine(v => Object.keys(v).length > 1, 'Provide campaign-group changes');
export const targetingUpdate = z.object({ campaign_id: id, targeting_criteria: targetingSchema.optional(), audience_expansion_enabled: z.boolean().optional() }).refine(v => v.targeting_criteria !== undefined || v.audience_expansion_enabled !== undefined, 'Provide targeting or explicit expansion settings');
export const isGeoFacet = (facet: string) => ['urn:li:adTargetingFacet:locations', 'urn:li:adTargetingFacet:profileLocations'].includes(facet);
export const targetingEntitiesInput = z.object({
  account_id: id,
  facet: z.string().regex(/^urn:li:adTargetingFacet:[A-Za-z]+$/),
  query: z.string().trim().min(1).max(255).optional().describe('Search text selects native typeahead; required for locations/profileLocations.'),
  entity_type: z.enum(['AGE', 'COMPANY', 'COMPANY_SIZE', 'DEGREE', 'FIELD_OF_STUDY', 'FUNCTION', 'GENDER', 'GROUP', 'INDUSTRY', 'INTEREST', 'LOCALE', 'SCHOOL', 'SENIORITY', 'SKILL', 'TITLE', 'YEARS_OF_EXPERIENCE', 'MEMBER_BEHAVIOR']).optional(),
  use_case: z.literal('CONNECTED_TELEVISION_ONLY_CAMPAIGN').optional(),
  locale: z.object({ language: z.string().regex(/^[a-z]{2}$/), country: z.string().regex(/^[A-Z]{2}$/) }).strict().optional(),
  start: z.number().int().nonnegative().safe().default(0),
  count: z.number().int().min(1).max(100).default(50),
}).strict().superRefine((value, ctx) => {
  if (!value.query && isGeoFacet(value.facet)) ctx.addIssue({ code: 'custom', path: ['query'], message: 'Location facets require a typeahead query after the Bing Geo migration' });
  if (!value.query && (value.entity_type || value.use_case)) ctx.addIssue({ code: 'custom', path: ['query'], message: 'entity_type/use_case require a typeahead query' });
  if (!Number.isSafeInteger(value.start + value.count)) ctx.addIssue({ code: 'custom', path: ['start'], message: 'Pagination offset exceeds the safe integer range' });
});

export function linkedinManagementTools(provider: LinkedInAdsProvider): AnyToolDefinition[] {
  const account = { account_id: id };
  const read = <T extends z.ZodRawShape>(name: string, description: string, input: z.ZodObject<T>, handler: (input: z.output<z.ZodObject<T>>) => Promise<unknown>) => defineTool({ name, namespace: 'linkedin', description, input, annotations: { readOnly: true }, handler });
  const write = (name: string, description: string, payload: z.ZodObject, kind: 'create' | 'update' | 'remove' = 'update') => guardedWriteTool({ name, namespace: 'linkedin', provider: 'linkedin', description, payload, kind });
  return [
    read('linkedin_get_campaign', 'Read exact account-owned campaign settings, native targeting, bid, budgets and schedule.', z.object({ ...account, campaign_id: id }), v => provider.getCampaign(v.account_id, v.campaign_id)),
    read('linkedin_get_campaign_group', 'Read one account-owned campaign group, including shared/dynamic budget settings and schedule.', z.object({ ...account, campaign_group_id: id }), v => provider.management.group(v.account_id, v.campaign_group_id)),
    read('linkedin_targeting_facets', `Read available native targeting facets and supported entity finders. ${NON_DISCRIMINATION_NOTICE}`, z.object(account), v => provider.management.facets(v.account_id)),
    read('linkedin_targeting_entities', `Search native targeting entities with query (typeahead), or browse a supported facet without query. Locations/profileLocations require query and return modern geo URNs. Missing or contradictory paging is reported as unknown completeness. ${NON_DISCRIMINATION_NOTICE}`, targetingEntitiesInput, v => provider.management.entities(v)),
    write('linkedin_create_campaign_group', 'Create a native DRAFT campaign group. paused_creation coerces requested ACTIVE to non-serving DRAFT because LinkedIn does not create groups as PAUSED. Optional total cap uses micros.', groupCreate, 'create'),
    write('linkedin_update_campaign_group', 'Edit supplied group name/start/end fields, preserving the existing schedule. Does not change status or budgeting mode.', updateGroup),
    write('linkedin_set_campaign_group_status', 'Pause, activate or archive an owned group. Activation requires explicit advertiser confirmation; affects eligibility of all contained campaigns.', z.object({ campaign_group_id: id, status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']), non_political_consent: z.literal(true).optional() })),
    write('linkedin_set_campaign_group_budget', 'Change an existing ordinary group lifetime cap in micros, preserving currency and end time. Dynamic group-budget mode is rejected.', z.object({ campaign_group_id: id, budget_micros: micros })),
    write('linkedin_delete_campaign_group', 'Delete an empty draft group or request PENDING_DELETION for other states. Rejects groups containing non-removed campaigns; clean children first.', z.object({ campaign_group_id: id }), 'remove'),
    write('linkedin_update_campaign', 'Edit supplied campaign name/start/end fields, preserving omitted settings and status.', updateCampaign),
    write('linkedin_set_campaign_schedule', 'Change LinkedIn campaign start/end times (ISO 8601 with UTC offset) without changing its status. Omitted fields stay unchanged. An end time can be moved but not removed.', setCampaignSchedule),
    write('linkedin_update_targeting', `Replace supplied include clauses while preserving an omitted exclusion clause. Expansion changes must be explicit. To target or leave out customer lists and website visitors, use targeting_facet and targeting_urn from linkedin_matched_audiences. ${NON_DISCRIMINATION_NOTICE}`, targetingUpdate),
    write('linkedin_set_bid', 'Change an existing campaign unitCost in integer micros, preserving its currency, pricing model and bidding strategy. Current value is required for policy checks.', z.object({ campaign_id: id, bid_micros: micros })),
    write('linkedin_delete_campaign', 'Delete a draft campaign or request PENDING_DELETION for a non-draft. Rejects campaigns with non-removed creatives; clean children first.', z.object({ campaign_id: id }), 'remove'),
  ];
}
