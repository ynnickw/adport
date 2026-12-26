import { defineTool, guardedWriteTool, type AnyToolDefinition } from '@adport/core';
import {
  archiveEntitySchema, createAdGroupSchema, createAdSchema, createCampaignSchema, listAdGroupsSchema, listAdsSchema, listCampaignsSchema,
  renameAdGroupSchema, renameCampaignSchema,
  setAdGroupStatusSchema, setAdStatusSchema, setBudgetSchema, setCampaignScheduleSchema, setCampaignStatusSchema, uploadImageSchema,
} from './schemas.js';
import type { OpenAIAdsProvider } from './provider.js';
import { openaiConversionTools } from './conversions.js';
import { openaiEventTools } from './events.js';
import { openaiHistoryTools } from './history.js';

export function openaiTools(provider: OpenAIAdsProvider): AnyToolDefinition[] {
  return [
    ...openaiConversionTools(provider),
    ...openaiEventTools(),
    ...openaiHistoryTools(provider),
    defineTool({ name: 'openai_list_campaigns', namespace: 'openai', description: 'List OpenAI Ads (ChatGPT ads) campaigns in the connected ad account, with status and budgets in micros.',
      input: listCampaignsSchema, annotations: { readOnly: true }, handler: input => provider.listCampaigns(input.account_id) }),
    defineTool({ name: 'openai_ad_groups', namespace: 'openai', description: 'List OpenAI Ads ad groups, optionally for one campaign.',
      input: listAdGroupsSchema, annotations: { readOnly: true }, handler: input => provider.listAdGroups(input.account_id, input.campaign_id) }),
    defineTool({ name: 'openai_ads', namespace: 'openai', description: 'List OpenAI Ads ads with status and review status, optionally for one ad group.',
      input: listAdsSchema, annotations: { readOnly: true }, handler: input => provider.listAds(input.account_id, input.ad_group_id) }),
    guardedWriteTool({ name: 'openai_create_campaign', namespace: 'openai', provider: 'openai', kind: 'create',
      description: 'Create a paused OpenAI Ads campaign. Spend limits use integer micros; platform currency minimums apply. Target countries or location IDs. Conversion bidding needs one event setting. Supply objective with billing_event_type, or use bidding_type. Preview is local.', payload: createCampaignSchema }),
    guardedWriteTool({ name: 'openai_create_ad_group', namespace: 'openai', provider: 'openai', kind: 'create',
      description: 'Create a paused OpenAI Ads ad group with its bidding and context hints. Match the campaign goal: target_cpc or maximize_clicks for clicks, target_cpa or maximize_conversions for conversions, fixed_bid for reach. The maximize strategies need a daily campaign budget.', payload: createAdGroupSchema }),
    guardedWriteTool({ name: 'openai_upload_image', namespace: 'openai', provider: 'openai', kind: 'create',
      description: 'Upload a JPEG, PNG or WebP image of at least 640 × 640 pixels for OpenAI Ads. Returns the file_id for openai_create_ad.', payload: uploadImageSchema }),
    guardedWriteTool({ name: 'openai_create_ad', namespace: 'openai', provider: 'openai', kind: 'create',
      description: 'Create a paused OpenAI Ads ad with one image in an ad group. OpenAI reviews it after creation.', payload: createAdSchema }),
    guardedWriteTool({ name: 'openai_rename_campaign', namespace: 'openai', provider: 'openai', kind: 'update',
      description: 'Rename an OpenAI Ads campaign.', payload: renameCampaignSchema }),
    guardedWriteTool({ name: 'openai_rename_ad_group', namespace: 'openai', provider: 'openai', kind: 'update',
      description: 'Rename an OpenAI Ads ad group.', payload: renameAdGroupSchema }),
    guardedWriteTool({ name: 'openai_set_campaign_status', namespace: 'openai', provider: 'openai', kind: 'update',
      description: 'Pause or activate an OpenAI Ads campaign; reads its current status first.', payload: setCampaignStatusSchema }),
    guardedWriteTool({ name: 'openai_set_campaign_schedule', namespace: 'openai', provider: 'openai', kind: 'update',
      description: 'Change OpenAI Ads campaign start/end times (ISO 8601 with UTC offset) without changing its status. Omitted fields stay unchanged; end_time null removes the end date.', payload: setCampaignScheduleSchema }),
    guardedWriteTool({ name: 'openai_set_ad_group_status', namespace: 'openai', provider: 'openai', kind: 'update',
      description: 'Pause or activate an OpenAI Ads ad group; reads its current status first.', payload: setAdGroupStatusSchema }),
    guardedWriteTool({ name: 'openai_set_ad_status', namespace: 'openai', provider: 'openai', kind: 'update',
      description: 'Pause or activate an OpenAI Ads ad; reads its current status first.', payload: setAdStatusSchema }),
    guardedWriteTool({ name: 'openai_archive_entity', namespace: 'openai', provider: 'openai', kind: 'remove',
      description: 'Permanently archive one OpenAI Ads campaign, ad group or ad. OpenAI has no delete, and an archived item can never run again. Prefer pausing.', payload: archiveEntitySchema }),
    guardedWriteTool({ name: 'openai_set_budget', namespace: 'openai', provider: 'openai', kind: 'update',
      description: 'Update an OpenAI Ads campaign’s existing daily or lifetime spend limit in integer micros; reads the current value for policy checks. Budget-type changes are not supported.', payload: setBudgetSchema }),
  ];
}
