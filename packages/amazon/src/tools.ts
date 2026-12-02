import { defineTool, guardedWriteTool, type AnyToolDefinition } from '@adport/core';
import {
  listAdGroupsSchema, listCampaignsSchema, listKeywordsSchema, listProductAdsSchema, reportInputSchema,
  setBudgetSchema, setCampaignStatusSchema, setKeywordBidsSchema,
} from './schemas.js';
import type { AmazonAdsProvider } from './provider.js';

export function amazonTools(provider: AmazonAdsProvider): AnyToolDefinition[] {
  return [
    defineTool({ name: 'amazon_list_campaigns', namespace: 'amazon', description: 'List Sponsored Products campaigns for one Amazon Ads profile (advertiser and marketplace) with state, targeting type and daily budget.',
      input: listCampaignsSchema, annotations: { readOnly: true, openWorld: true }, handler: input => provider.listCampaigns(input) }),
    defineTool({ name: 'amazon_ad_groups', namespace: 'amazon', description: 'List Sponsored Products ad groups with state and default bid, optionally for one campaign.',
      input: listAdGroupsSchema, annotations: { readOnly: true, openWorld: true }, handler: input => provider.listAdGroups(input) }),
    defineTool({ name: 'amazon_ads', namespace: 'amazon', description: 'List Sponsored Products product ads (advertised ASIN or SKU) with state, optionally for one campaign or ad group.',
      input: listProductAdsSchema, annotations: { readOnly: true, openWorld: true }, handler: input => provider.listProductAds(input) }),
    defineTool({ name: 'amazon_keywords', namespace: 'amazon', description: 'List manual Sponsored Products keywords with match type, state and bid, optionally for one campaign or ad group.',
      input: listKeywordsSchema, annotations: { readOnly: true, openWorld: true }, handler: input => provider.listKeywords(input) }),
    defineTool({ name: 'amazon_report', namespace: 'amazon', description: 'Sponsored Products campaign or advertised-product report (impressions, clicks, cost, purchases, sales) for up to 31 days, with currency and click attribution window. Returns report_id while Amazon is still generating it.',
      input: reportInputSchema, annotations: { readOnly: true, openWorld: true }, handler: input => provider.nativeReport(input) }),
    guardedWriteTool({ name: 'amazon_set_campaign_status', namespace: 'amazon', provider: 'amazon', kind: 'update', openWorld: true,
      description: 'Pause or enable an Amazon Sponsored Products campaign; reads its current state first.', payload: setCampaignStatusSchema }),
    guardedWriteTool({ name: 'amazon_set_budget', namespace: 'amazon', provider: 'amazon', kind: 'update', openWorld: true,
      description: 'Set an Amazon Sponsored Products campaign daily budget in account currency units; reads the current budget for policy checks.', payload: setBudgetSchema }),
    guardedWriteTool({ name: 'amazon_set_keyword_bids', namespace: 'amazon', provider: 'amazon', kind: 'update', openWorld: true,
      description: 'Update bids for up to 100 manual Sponsored Products keywords in account currency units. Partial rejections are reported per keyword.', payload: setKeywordBidsSchema }),
  ];
}
