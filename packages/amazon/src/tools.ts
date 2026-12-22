import { defineTool, guardedWriteTool, type AnyToolDefinition } from '@adport/core';
import {
  addKeywordsSchema, addNegativesSchema, addTargetsSchema, createAdGroupSchema, createAdSchema, createCampaignSchema,
  listAdGroupsSchema, listCampaignsSchema, listProductAdsSchema, listTargetingSchema, removeNegativesSchema, reportInputSchema,
  setAdGroupBidSchema, setAdGroupStatusSchema, setAdStatusSchema, setBudgetSchema, setCampaignStatusSchema, setTargetingBidsSchema, setTargetingStatusSchema,
} from './schemas.js';
import type { AmazonAdsProvider } from './provider.js';

export function amazonTools(provider: AmazonAdsProvider): AnyToolDefinition[] {
  const read = { namespace: 'amazon', annotations: { readOnly: true, openWorld: true } } as const;
  const write = { namespace: 'amazon', provider: 'amazon', openWorld: true } as const;
  return [
    defineTool({ ...read, name: 'amazon_list_campaigns', description: 'List Sponsored Products campaigns for one Amazon Ads profile (advertiser and marketplace) with state, targeting type and daily budget.',
      input: listCampaignsSchema, handler: input => provider.listCampaigns(input) }),
    defineTool({ ...read, name: 'amazon_ad_groups', description: 'List Sponsored Products ad groups with state and default bid, optionally for one campaign.',
      input: listAdGroupsSchema, handler: input => provider.listAdGroups(input) }),
    defineTool({ ...read, name: 'amazon_ads', description: 'List Sponsored Products product ads (advertised ASIN or SKU) with state, optionally for one campaign or ad group.',
      input: listProductAdsSchema, handler: input => provider.listProductAds(input) }),
    defineTool({ ...read, name: 'amazon_targeting', description: 'List Sponsored Products keywords, product/category/automatic targets, or negative keywords and products, with state, match type or expression, and bid.',
      input: listTargetingSchema, handler: input => provider.listTargeting(input) }),
    defineTool({ ...read, name: 'amazon_report', description: 'Sponsored Products report by campaign, advertised product, search term or keyword/target (impressions, clicks, cost, purchases, sales) for up to 31 days, with currency and click attribution window. Returns report_id while Amazon is still generating it.',
      input: reportInputSchema, handler: input => provider.nativeReport(input) }),

    guardedWriteTool({ ...write, name: 'amazon_set_campaign_status', kind: 'update',
      description: 'Pause or enable an Amazon Sponsored Products campaign; reads its current state first.', payload: setCampaignStatusSchema }),
    guardedWriteTool({ ...write, name: 'amazon_set_ad_group_status', kind: 'update',
      description: 'Pause or enable an Amazon Sponsored Products ad group.', payload: setAdGroupStatusSchema }),
    guardedWriteTool({ ...write, name: 'amazon_set_ad_status', kind: 'update',
      description: 'Pause or enable an Amazon Sponsored Products product ad.', payload: setAdStatusSchema }),
    guardedWriteTool({ ...write, name: 'amazon_set_targeting_status', kind: 'update',
      description: 'Pause or enable up to 100 Sponsored Products keywords or targets.', payload: setTargetingStatusSchema }),
    guardedWriteTool({ ...write, name: 'amazon_set_budget', kind: 'update',
      description: 'Set an Amazon Sponsored Products campaign daily budget in account currency units; reads the current budget for policy checks.', payload: setBudgetSchema }),
    guardedWriteTool({ ...write, name: 'amazon_set_ad_group_bid', kind: 'update',
      description: 'Set the default bid of an Amazon Sponsored Products ad group. Keywords and targets without their own bid use it.', payload: setAdGroupBidSchema }),
    guardedWriteTool({ ...write, name: 'amazon_set_targeting_bids', kind: 'update',
      description: 'Update bids for up to 100 Sponsored Products keywords or targets in account currency units. Partial rejections are reported per item.', payload: setTargetingBidsSchema }),

    guardedWriteTool({ ...write, name: 'amazon_create_campaign', kind: 'create',
      description: 'Create a PAUSED Amazon Sponsored Products campaign with a daily budget. Add an ad group, product ads and targeting before enabling it.', payload: createCampaignSchema }),
    guardedWriteTool({ ...write, name: 'amazon_create_ad_group', kind: 'create',
      description: 'Create a PAUSED ad group with a default bid in a Sponsored Products campaign.', payload: createAdGroupSchema }),
    guardedWriteTool({ ...write, name: 'amazon_create_ad', kind: 'create',
      description: 'Create a PAUSED product ad for one SKU (sellers) or ASIN (vendors) in a Sponsored Products ad group.', payload: createAdSchema }),
    guardedWriteTool({ ...write, name: 'amazon_add_keywords', kind: 'create',
      description: 'Add up to 100 PAUSED keywords to an ad group of a manual Sponsored Products campaign.', payload: addKeywordsSchema }),
    guardedWriteTool({ ...write, name: 'amazon_add_targets', kind: 'create',
      description: 'Add up to 100 PAUSED product or category targets to an ad group of a manual Sponsored Products campaign.', payload: addTargetsSchema }),
    guardedWriteTool({ ...write, name: 'amazon_add_negatives', kind: 'create',
      description: 'Exclude up to 100 keywords, or products and brands, from a Sponsored Products campaign or ad group. Takes effect immediately because it only excludes traffic.', payload: addNegativesSchema }),
    guardedWriteTool({ ...write, name: 'amazon_remove_negatives', kind: 'remove',
      description: 'Permanently archive up to 100 Sponsored Products negative keywords or products, so ads can match that traffic again.', payload: removeNegativesSchema }),
  ];
}
