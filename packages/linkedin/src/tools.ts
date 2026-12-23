import { z } from 'zod';
import { defineTool, guardedWriteTool, type AnyToolDefinition } from '@adport/core';
import type { LinkedInAdsProvider } from './provider.js';
import { createCampaignSchema, linkedinId, NON_DISCRIMINATION_NOTICE, setBudgetSchema, setStatusSchema } from './schemas.js';
import { linkedinCreativeTools } from './creative-tools.js';
import { linkedinManagementTools } from './management-tools.js';
import { linkedinMediaTools } from './media.js';
import { linkedinSponsoredTools } from './sponsored-tools.js';
import { linkedinPlanningTools } from './planning.js';
import { linkedinAudienceTools } from './audiences.js';
import { linkedinReportingTools } from './reporting.js';
import { linkedinMeasurementTools } from './measurement.js';
import { linkedinEventTools } from './events.js';
import { linkedinMatchedAudienceTools } from './matched-audiences.js';
import { linkedinLeadCreativeTools } from './lead-creatives.js';
import { linkedinLeadFormTools } from './lead-forms.js';

export function linkedinTools(provider: LinkedInAdsProvider): AnyToolDefinition[] {
  return [
    ...linkedinLeadFormTools(provider),
    ...linkedinLeadCreativeTools(provider),
    ...linkedinMeasurementTools(provider),
    ...linkedinEventTools(),
    ...linkedinReportingTools(provider),
    ...linkedinPlanningTools(provider),
    ...linkedinAudienceTools(provider),
    ...linkedinMatchedAudienceTools(provider),
    ...linkedinCreativeTools(provider),
    ...linkedinManagementTools(provider),
    ...linkedinMediaTools(provider),
    ...linkedinSponsoredTools(provider),
    defineTool({ name: 'linkedin_get_account', namespace: 'linkedin', description: 'Read exact native account settings, status and organization reference after verifying the selected account ID. Account discovery does not establish billing readiness or Page permissions.', input: z.object({ account_id: linkedinId }), annotations: { readOnly: true }, handler: input => provider.getAccount(input.account_id) }),
    defineTool({ name: 'linkedin_list_campaigns', namespace: 'linkedin', description: 'List LinkedIn campaigns, including inactive campaigns.', input: z.object({ account_id: linkedinId }), annotations: { readOnly: true }, handler: input => provider.listCampaigns(input.account_id) }),
    defineTool({ name: 'linkedin_list_campaign_groups', namespace: 'linkedin', description: 'List LinkedIn campaign groups to select a parent for campaign creation.', input: z.object({ account_id: linkedinId }), annotations: { readOnly: true }, handler: input => provider.listCampaignGroups(input.account_id) }),
    guardedWriteTool({ name: 'linkedin_create_campaign', namespace: 'linkedin', provider: 'linkedin', kind: 'create', description: `Create a paused LinkedIn campaign with account-currency budgets in micros. Explicit non-political advertiser consent required. To target or leave out customer lists and website visitors, use targeting_facet and targeting_urn from linkedin_matched_audiences. Preview is local. ${NON_DISCRIMINATION_NOTICE}`, payload: createCampaignSchema }),
    guardedWriteTool({ name: 'linkedin_set_campaign_status', namespace: 'linkedin', provider: 'linkedin', kind: 'update', description: 'Pause or activate a LinkedIn campaign. Activation requires explicit non-political advertiser consent.', payload: setStatusSchema }),
    guardedWriteTool({ name: 'linkedin_set_budget', namespace: 'linkedin', provider: 'linkedin', kind: 'update', description: 'Change an existing daily or total LinkedIn campaign budget in integer micros, preserving currency and other budget fields.', payload: setBudgetSchema }),
  ];
}
