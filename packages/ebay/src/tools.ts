import { defineTool, guardedWriteTool, type AnyToolDefinition } from '@adport/core';
import { campaignIdSchema, eligibilityInputSchema, listAdsSchema, listCampaignsSchema, renameCampaignSchema, setAdRateSchema, setAdStatusSchema, setBudgetSchema, setCampaignScheduleSchema, setCampaignStatusSchema } from './schemas.js';
import type { EbayProvider } from './provider.js';

export function ebayTools(provider: EbayProvider): AnyToolDefinition[] {
  return [
    defineTool({ name: 'ebay_advertising_eligibility', namespace: 'ebay',
      description: 'Check whether the seller may use Promoted Listings General (cost per sale) and Priority (cost per click) on a marketplace, with the reason and next step when ineligible.',
      input: eligibilityInputSchema, annotations: { readOnly: true }, catalog: { category: 'administration', exposure: 'standard' },
      handler: async input => ({ account_id: input.account_id, programs: await provider.eligibility(input.account_id) }) }),
    defineTool({ name: 'ebay_list_campaigns', namespace: 'ebay',
      description: 'List Promoted Listings campaigns on one marketplace with status, funding model (COST_PER_SALE General or COST_PER_CLICK Priority), ad rate percent or daily budget.',
      input: listCampaignsSchema, annotations: { readOnly: true },
      handler: async input => ({ items: await provider.listCampaigns(input.account_id, { status: input.status, fundingModel: input.funding_model }) }) }),
    defineTool({ name: 'ebay_ads', namespace: 'ebay',
      description: 'List the promoted listings (ads) of one campaign with listing ID, ad rate percent and status.',
      input: listAdsSchema, annotations: { readOnly: true }, catalog: { category: 'campaigns', exposure: 'standard' },
      handler: input => provider.listAds(input.account_id, input.campaign_id, input.limit) }),
    guardedWriteTool({ name: 'ebay_set_campaign_status', namespace: 'ebay', provider: 'ebay', kind: 'update',
      description: 'Pause a RUNNING eBay campaign or resume a PAUSED one; reads its current status first.', payload: setCampaignStatusSchema }),
    guardedWriteTool({ name: 'ebay_set_ad_status', namespace: 'ebay', provider: 'ebay', kind: 'update',
      description: 'Pause or activate one ad of a Priority (cost-per-click) eBay campaign. eBay has no such switch for ads of General campaigns.', payload: setAdStatusSchema }),
    guardedWriteTool({ name: 'ebay_rename_campaign', namespace: 'ebay', provider: 'ebay', kind: 'update',
      description: 'Rename an eBay campaign (up to 80 characters). The name must differ from your other campaigns; its dates stay as they are.', payload: renameCampaignSchema }),
    guardedWriteTool({ name: 'ebay_set_campaign_schedule', namespace: 'ebay', provider: 'ebay', kind: 'update',
      description: 'Change eBay campaign start/end times (ISO 8601 with UTC offset, not in the past) without changing its status. Omitted fields stay unchanged; end_time null removes the end date. The start can only change before the campaign has started.', payload: setCampaignScheduleSchema }),
    guardedWriteTool({ name: 'ebay_end_campaign', namespace: 'ebay', provider: 'ebay', kind: 'remove',
      description: 'Permanently end a RUNNING or PAUSED eBay campaign. An ended campaign cannot run again; pause it if it may.', payload: campaignIdSchema }),
    guardedWriteTool({ name: 'ebay_delete_campaign', namespace: 'ebay', provider: 'ebay', kind: 'remove',
      description: 'Permanently delete an ENDED eBay campaign. eBay only deletes ended campaigns, so end it first with ebay_end_campaign.', payload: campaignIdSchema }),
    guardedWriteTool({ name: 'ebay_set_budget', namespace: 'ebay', provider: 'ebay', kind: 'update',
      description: 'Change the daily budget of a Priority (cost-per-click) eBay campaign, in micros of the marketplace currency (whole cents). Reads the current budget for policy checks.', payload: setBudgetSchema }),
    guardedWriteTool({ name: 'ebay_set_ad_rate', namespace: 'ebay', provider: 'ebay', kind: 'update',
      description: 'Change the fixed ad rate (percent of the sale price, 2.0–100.0) of a rules-based General (cost-per-sale) eBay campaign. A percentage, not a budget.', payload: setAdRateSchema,
      catalog: { category: 'campaigns', exposure: 'standard' } }),
  ];
}
