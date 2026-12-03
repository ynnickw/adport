import { defineTool, guardedWriteTool, type AnyToolDefinition } from '@adport/core';
import { listAppsSchema, listCampaignsSchema, reportSchema, setBudgetSchema, setCampaignStatusSchema } from './schemas.js';
import type { UnityProvider } from './provider.js';

export function unityTools(provider: UnityProvider): AnyToolDefinition[] {
  return [
    defineTool({ name: 'unity_list_apps', namespace: 'unity', description: 'List the organization’s Unity Ads advertised applications with store, platform and application ID.',
      input: listAppsSchema, annotations: { readOnly: true }, handler: input => provider.listApps(input.account_id) }),
    defineTool({ name: 'unity_list_campaigns', namespace: 'unity', description: 'List Unity Ads campaigns with status, application, optimization type and budgets in microdollars (USD).',
      input: listCampaignsSchema, annotations: { readOnly: true },
      handler: input => provider.listCampaigns(input.account_id, { applicationId: input.application_id, status: input.status, includeBudget: input.include_budget, limit: input.limit }) }),
    defineTool({ name: 'unity_report', namespace: 'unity', description: 'Read Unity Ads acquisition statistics (starts, views, clicks, installs, spend and CPI in USD) by campaign, app, country, creative pack, platform or store. One request per call; Unity allows 30 per 30 minutes.',
      input: reportSchema, annotations: { readOnly: true }, handler: input => provider.acquisitionReport(input) }),
    guardedWriteTool({ name: 'unity_set_campaign_status', namespace: 'unity', provider: 'unity', kind: 'update',
      description: 'Pause or activate a Unity Ads campaign; reads its current status first.', payload: setCampaignStatusSchema }),
    guardedWriteTool({ name: 'unity_set_budget', namespace: 'unity', provider: 'unity', kind: 'update',
      description: 'Set a Unity Ads campaign’s campaign-level daily budget in microdollars (whole cents); reads the current budget for policy checks. Per-country daily budgets are refused.', payload: setBudgetSchema }),
  ];
}
