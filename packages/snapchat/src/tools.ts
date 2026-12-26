import { z } from 'zod';
import { defineTool, guardedWriteTool, type AnyToolDefinition } from '@adport/core';
import { createCampaignSchema, renameCampaignSchema, setBudgetSchema, setScheduleSchema, setStatusSchema, snapchatId } from './schemas.js';
import type { SnapchatAdsProvider } from './provider.js';
import { snapchatCreativeTools } from './creative-tools.js';
import { snapchatEventTools } from './events.js';
import { snapchatHistoryTools } from './history.js';
import { snapchatManagementTools } from './management-tools.js';

export function snapchatTools(provider: SnapchatAdsProvider): AnyToolDefinition[] {
  return [
    ...snapchatCreativeTools(provider),
    ...snapchatManagementTools(provider),
    ...snapchatEventTools(),
    ...snapchatHistoryTools(provider),
    defineTool({ name: 'snapchat_list_campaigns', namespace: 'snapchat', description: 'List Snapchat campaigns in the selected ad account.',
      input: z.object({ account_id: snapchatId }), annotations: { readOnly: true }, handler: input => provider.listCampaigns(input.account_id) }),
    guardedWriteTool({ name: 'snapchat_create_campaign', namespace: 'snapchat', provider: 'snapchat', kind: 'create',
      description: 'Create a Snapchat campaign, paused by default. Budget fields use integer micro-currency. Preview is local, not server validation.', payload: createCampaignSchema }),
    guardedWriteTool({ name: 'snapchat_set_campaign_status', namespace: 'snapchat', provider: 'snapchat', kind: 'update',
      description: 'Pause or activate a Snapchat campaign after verifying account ownership.', payload: setStatusSchema }),
    guardedWriteTool({ name: 'snapchat_rename_campaign', namespace: 'snapchat', provider: 'snapchat', kind: 'update',
      description: 'Rename a Snapchat campaign.', payload: renameCampaignSchema }),
    guardedWriteTool({ name: 'snapchat_set_campaign_schedule', namespace: 'snapchat', provider: 'snapchat', kind: 'update',
      description: 'Change Snapchat campaign start/end times (ISO 8601 with UTC offset) without changing its status. Omitted fields stay unchanged; end_time null removes the end date. The preview names ad squads that end earlier.', payload: setScheduleSchema }),
    guardedWriteTool({ name: 'snapchat_set_budget', namespace: 'snapchat', provider: 'snapchat', kind: 'update',
      description: 'Set a Snapchat campaign daily budget or lifetime cap in integer micros; reads the existing value for policy checks.', payload: setBudgetSchema }),
  ];
}
