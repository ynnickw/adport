export interface CampaignBudgetMapping {
  idField: 'campaign_id' | 'object_id';
  amountField: string;
  unit: 'whole' | 'cents' | 'micros';
  extra?: Readonly<Record<string, string>>;
  totalTool?: string;
  totalAmountField?: string;
  totalExtra?: Readonly<Record<string, string>>;
  /** Provider updates the campaign's existing daily or lifetime budget using one amount field. */
  preservesType?: boolean;
}

export interface AdGroupBudgetMapping {
  tool: string;
  idField: string;
  amountField: string;
  unit: 'whole' | 'cents' | 'micros';
  extra?: Readonly<Record<string, string>>;
  totalTool?: string;
  totalAmountField?: string;
  totalExtra?: Readonly<Record<string, string>>;
  /** Provider updates the ad group's existing DAILY/LIFETIME schedule using one amount field. */
  preservesType?: boolean;
}

export interface RenameMapping {
  tool: string;
  idField: string;
  requiresCampaignId?: boolean;
  /** The native tool also edits other settings, so the shared rename does not replace it in tool lists. */
  editsMore?: boolean;
}

interface CampaignMapping {
  list: string;
  collection?: 'campaigns' | 'items' | 'rows';
  fields?: readonly [id: string, name: string, status: string];
  activation?: readonly [field: string, value: string];
  budget?: CampaignBudgetMapping;
  rename: RenameMapping;
}

export interface EntityStatusMapping {
  idField: string;
  arrayId?: boolean;
  field: string;
  /** Omit when activation needs a consent that only the native tool asks for. */
  active?: string;
  paused: string;
  requiresCampaignId?: boolean;
  requiresAdGroupId?: boolean;
}

export interface AdGroupMapping {
  list: string;
  collection?: 'rows' | 'ad_groups' | 'result' | 'items' | 'ad_sets';
  fields?: readonly [id: string, name: string, status: string, campaignId: string];
  requiresCampaignId?: boolean;
  statusTool?: string;
  statusInput?: EntityStatusMapping;
  budget?: AdGroupBudgetMapping;
  rename: RenameMapping;
}

export interface AdMapping {
  list: string;
  creativeTool?: string;
  collection?: 'rows' | 'creatives' | 'items';
  fields?: readonly [id: string, name: string, status: string, campaignId: string, adGroupId?: string];
  creativeCard?: boolean;
  requiresCampaignId?: boolean;
  requiresAdGroupId?: boolean;
  statusTool?: string;
  statusInput?: EntityStatusMapping;
}

export const CAMPAIGN_MAPPINGS = {
  apple: { list: 'apple_campaigns', collection: 'campaigns', activation: ['status', 'ENABLED'], budget: { idField: 'campaign_id', amountField: 'daily_budget', unit: 'whole' }, rename: { tool: 'apple_rename_campaign', idField: 'campaign_id' } },
  ebay: { list: 'ebay_list_campaigns', collection: 'items', fields: ['campaignId', 'campaignName', 'campaignStatus'], activation: ['status', 'active'], budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros' }, rename: { tool: 'ebay_rename_campaign', idField: 'campaign_id' } },
  google: { list: 'google_gaql', collection: 'rows', activation: ['status', 'ENABLED'], budget: { idField: 'campaign_id', amountField: 'daily_budget_micros', unit: 'micros' }, rename: { tool: 'google_rename_campaign', idField: 'campaign_id' } },
  gravity: { list: 'gravity_list_campaigns', collection: 'items', fields: ['campaign_id', 'name', 'status'], activation: ['status', 'active'], budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { field: 'daily_budget' }, totalExtra: { field: 'total_budget' } }, rename: { tool: 'gravity_rename_campaign', idField: 'campaign_id' } },
  linkedin: { list: 'linkedin_list_campaigns', budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { budget_type: 'DAILY' }, totalExtra: { budget_type: 'TOTAL' } }, rename: { tool: 'linkedin_update_campaign', idField: 'campaign_id', editsMore: true } },
  meta: { list: 'meta_list_campaigns', collection: 'campaigns', budget: { idField: 'object_id', amountField: 'daily_budget_cents', unit: 'cents', totalTool: 'meta_set_lifetime_budget', totalAmountField: 'lifetime_budget_cents' }, rename: { tool: 'meta_update_campaign', idField: 'campaign_id' } },
  microsoft: { list: 'microsoft_campaigns', collection: 'campaigns', fields: ['Id', 'Name', 'Status'], activation: ['status', 'Active'], budget: { idField: 'campaign_id', amountField: 'daily_budget', unit: 'whole' }, rename: { tool: 'microsoft_rename_campaign', idField: 'campaign_id' } },
  openai: { list: 'openai_list_campaigns', collection: 'items', activation: ['status', 'active'], budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { field: 'daily_spend_limit_micros' }, totalExtra: { field: 'lifetime_spend_limit_micros' } }, rename: { tool: 'openai_rename_campaign', idField: 'campaign_id' } },
  pinterest: { list: 'pinterest_list_campaigns', budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', preservesType: true }, rename: { tool: 'pinterest_rename_campaign', idField: 'campaign_id' } },
  reddit: { list: 'reddit_campaigns', collection: 'campaigns', fields: ['id', 'name', 'configured_status'], activation: ['configured_status', 'ACTIVE'], budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { budget_type: 'DAILY_SPEND' }, totalExtra: { budget_type: 'LIFETIME_SPEND' } }, rename: { tool: 'reddit_rename_campaign', idField: 'campaign_id' } },
  snapchat: { list: 'snapchat_list_campaigns', budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { field: 'daily_budget_micro' }, totalExtra: { field: 'lifetime_spend_cap_micro' } }, rename: { tool: 'snapchat_rename_campaign', idField: 'campaign_id' } },
  spotify: { list: 'spotify_list_campaigns', rename: { tool: 'spotify_rename_campaign', idField: 'campaign_id' } },
  tiktok: { list: 'tiktok_campaigns', collection: 'campaigns', fields: ['campaign_id', 'campaign_name', 'operation_status'], activation: ['operation_status', 'ENABLE'], budget: { idField: 'campaign_id', amountField: 'budget', unit: 'whole', preservesType: true }, rename: { tool: 'tiktok_rename_campaign', idField: 'campaign_id' } },
  x: { list: 'x_list_campaigns', fields: ['id', 'name', 'entity_status'], budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { budget_type: 'DAILY' }, totalExtra: { budget_type: 'TOTAL' } }, rename: { tool: 'x_rename_campaign', idField: 'campaign_id' } },
} satisfies Record<string, CampaignMapping>;

export const AD_GROUP_MAPPINGS = {
  apple: { list: 'apple_adgroups', collection: 'result', fields: ['id', 'name', 'status', 'campaignId'], statusTool: 'apple_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'status', active: 'ENABLED', paused: 'PAUSED' }, rename: { tool: 'apple_rename_ad_group', idField: 'ad_group_id' } },
  google: { list: 'google_gaql', collection: 'rows', statusTool: 'google_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'status', active: 'ENABLED', paused: 'PAUSED' }, rename: { tool: 'google_rename_ad_group', idField: 'ad_group_id' } },
  gravity: { list: 'gravity_ad_groups', collection: 'items', fields: ['id', 'name', 'status', 'campaign_id'], statusTool: 'gravity_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'status', active: 'active', paused: 'paused' }, rename: { tool: 'gravity_rename_ad_group', idField: 'ad_group_id' } },
  meta: { list: 'meta_list_ad_sets', collection: 'rows', fields: ['id', 'name', 'status', 'campaign_id'], statusTool: 'meta_set_ad_set_status', statusInput: { idField: 'ad_set_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' }, budget: { tool: 'meta_set_budget', idField: 'object_id', amountField: 'daily_budget_cents', unit: 'cents', totalTool: 'meta_set_lifetime_budget', totalAmountField: 'lifetime_budget_cents' }, rename: { tool: 'meta_update_ad_set', idField: 'ad_set_id' } },
  microsoft: { list: 'microsoft_ad_groups', collection: 'rows', fields: ['Id', 'Name', 'Status', 'CampaignId'], requiresCampaignId: true, statusTool: 'microsoft_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'status', active: 'Active', paused: 'Paused', requiresCampaignId: true }, rename: { tool: 'microsoft_update_ad_group', idField: 'ad_group_id', requiresCampaignId: true, editsMore: true } },
  openai: { list: 'openai_ad_groups', collection: 'items', fields: ['id', 'name', 'status', 'campaign_id'], statusTool: 'openai_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'status', active: 'active', paused: 'paused' }, rename: { tool: 'openai_rename_ad_group', idField: 'ad_group_id' } },
  pinterest: { list: 'pinterest_ad_groups', collection: 'items', fields: ['id', 'name', 'status', 'campaign_id'], statusTool: 'pinterest_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' }, budget: { tool: 'pinterest_set_ad_group_budget', idField: 'ad_group_id', amountField: 'budget_micros', unit: 'micros', preservesType: true }, rename: { tool: 'pinterest_update_ad_group', idField: 'ad_group_id', editsMore: true } },
  reddit: { list: 'reddit_ad_groups', collection: 'items', fields: ['id', 'name', 'configured_status', 'campaign_id'], statusTool: 'reddit_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'configured_status', active: 'ACTIVE', paused: 'PAUSED' }, budget: { tool: 'reddit_set_ad_group_budget', idField: 'ad_group_id', amountField: 'budget_micros', unit: 'micros', preservesType: true }, rename: { tool: 'reddit_update_ad_group', idField: 'ad_group_id', editsMore: true } },
  snapchat: { list: 'snapchat_adsquads', collection: 'items', fields: ['id', 'name', 'status', 'campaign_id'], statusTool: 'snapchat_set_adsquad_status', statusInput: { idField: 'ad_squad_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' }, budget: { tool: 'snapchat_set_adsquad_budget', idField: 'ad_squad_id', amountField: 'budget_micros', unit: 'micros', preservesType: true }, rename: { tool: 'snapchat_update_adsquad', idField: 'ad_squad_id', editsMore: true } },
  spotify: { list: 'spotify_ad_sets', collection: 'ad_sets', fields: ['id', 'name', 'status', 'campaign_id'], statusTool: 'spotify_set_ad_set_delivery', statusInput: { idField: 'ad_set_id', field: 'delivery', active: 'ON', paused: 'OFF' }, budget: { tool: 'spotify_set_budget', idField: 'ad_set_id', amountField: 'budget_micros', unit: 'micros', preservesType: true }, rename: { tool: 'spotify_rename_ad_set', idField: 'ad_set_id' } },
  tiktok: { list: 'tiktok_ad_groups', collection: 'ad_groups', fields: ['adgroup_id', 'adgroup_name', 'operation_status', 'campaign_id'], statusTool: 'tiktok_set_ad_group_status', statusInput: { idField: 'ad_group_ids', arrayId: true, field: 'operation_status', active: 'ENABLE', paused: 'DISABLE' }, budget: { tool: 'tiktok_set_ad_group_budget', idField: 'ad_group_id', amountField: 'budget', unit: 'whole', preservesType: true }, rename: { tool: 'tiktok_rename_ad_group', idField: 'ad_group_id' } },
  x: { list: 'x_list_line_items', fields: ['id', 'name', 'entity_status', 'campaign_id'], statusTool: 'x_set_line_item_status', statusInput: { idField: 'line_item_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' }, budget: { tool: 'x_set_line_item_budget', idField: 'line_item_id', amountField: 'budget_micros', unit: 'micros', extra: { budget_type: 'DAILY' }, totalExtra: { budget_type: 'TOTAL' } }, rename: { tool: 'x_update_line_item', idField: 'line_item_id', editsMore: true } },
} satisfies Record<string, AdGroupMapping>;

export const AD_MAPPINGS = {
  apple: { list: 'apple_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, statusTool: 'apple_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'ENABLED', paused: 'PAUSED' } },
  ebay: { list: 'ebay_ads', collection: 'items', fields: ['adId', 'listingId', 'adStatus', 'campaignId'], requiresCampaignId: true, statusTool: 'ebay_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'active', paused: 'paused', requiresCampaignId: true } },
  google: { list: 'google_gaql', creativeTool: 'google_ads', collection: 'rows', creativeCard: true, statusTool: 'google_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'ENABLED', paused: 'PAUSED', requiresAdGroupId: true } },
  gravity: { list: 'gravity_ads', collection: 'items', fields: ['id', 'title', 'status', 'campaign_id', 'ad_group_id'], requiresAdGroupId: true, statusTool: 'gravity_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'active', paused: 'paused' } },
  linkedin: { list: 'linkedin_creatives', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id'], creativeCard: true, statusTool: 'linkedin_set_creative_status', statusInput: { idField: 'creative_id', field: 'status', paused: 'PAUSED' } },
  meta: { list: 'meta_list_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, statusTool: 'meta_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' } },
  microsoft: { list: 'microsoft_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, requiresCampaignId: true, requiresAdGroupId: true, statusTool: 'microsoft_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'Active', paused: 'Paused', requiresCampaignId: true, requiresAdGroupId: true } },
  openai: { list: 'openai_ads', collection: 'items', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], statusTool: 'openai_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'active', paused: 'paused' } },
  pinterest: { list: 'pinterest_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, statusTool: 'pinterest_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' } },
  reddit: { list: 'reddit_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, statusTool: 'reddit_set_ad_status', statusInput: { idField: 'ad_id', field: 'configured_status', active: 'ACTIVE', paused: 'PAUSED' } },
  snapchat: { list: 'snapchat_ads', collection: 'items', fields: ['id', 'name', 'status', 'campaign_id', 'ad_squad_id'], statusTool: 'snapchat_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' } },
  spotify: { list: 'spotify_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, statusTool: 'spotify_set_ad_delivery', statusInput: { idField: 'ad_id', field: 'delivery', active: 'ON', paused: 'OFF' } },
  tiktok: { list: 'tiktok_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, statusTool: 'tiktok_set_ad_status', statusInput: { idField: 'ad_ids', arrayId: true, field: 'operation_status', active: 'ENABLE', paused: 'DISABLE' } },
  // X has no ad status. A post runs until it is removed from its line item.
  x: { list: 'x_promoted_posts', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, requiresAdGroupId: true },
} satisfies Record<string, AdMapping>;

export type CampaignProvider = keyof typeof CAMPAIGN_MAPPINGS;
export const CAMPAIGN_PROVIDERS: readonly CampaignProvider[] = Object.keys(CAMPAIGN_MAPPINGS) as CampaignProvider[];

export type AdGroupProvider = keyof typeof AD_GROUP_MAPPINGS;
export const AD_GROUP_PROVIDERS: readonly AdGroupProvider[] = Object.keys(AD_GROUP_MAPPINGS) as AdGroupProvider[];

export type AdEntityProvider = keyof typeof AD_MAPPINGS;
export const AD_PROVIDERS: readonly AdEntityProvider[] = Object.keys(AD_MAPPINGS) as AdEntityProvider[];

export function campaignMapping(provider: CampaignProvider): CampaignMapping {
  return CAMPAIGN_MAPPINGS[provider];
}

export function adGroupMapping(provider: AdGroupProvider): AdGroupMapping {
  return AD_GROUP_MAPPINGS[provider];
}

export function adMapping(provider: AdEntityProvider): AdMapping {
  return AD_MAPPINGS[provider];
}

const fullReplacements = new Map<string, string>();
const standardReplacements = new Map<string, string>();
const replaceRename = ({ tool, editsMore }: RenameMapping, shared: string) => {
  if (!editsMore) for (const map of [standardReplacements, fullReplacements]) map.set(tool, shared);
};
for (const [tool, shared] of [['meta_duplicate_campaign', 'campaign_duplicate'], ['meta_duplicate_ad_set', 'ad_group_duplicate'], ['meta_duplicate_ad', 'ad_duplicate']] as const) {
  for (const map of [standardReplacements, fullReplacements]) map.set(tool, shared);
}
for (const provider of CAMPAIGN_PROVIDERS) {
  replaceRename(campaignMapping(provider).rename, 'campaign_rename');
  if (provider !== 'google') standardReplacements.set(campaignMapping(provider).list, 'campaigns_list');
  if (provider !== 'linkedin') {
    standardReplacements.set(provider + '_set_campaign_status', 'campaign_set_status');
    fullReplacements.set(provider + '_set_campaign_status', 'campaign_set_status');
  }
  const budget = campaignMapping(provider).budget;
  if (budget) {
    standardReplacements.set(provider + '_set_budget', 'campaign_set_budget');
    if (budget.totalTool) standardReplacements.set(budget.totalTool, 'campaign_set_budget');
    // Keep Meta minor-unit tools in Full for zero-decimal currencies (e.g. JPY, KRW, VND).
    if (provider !== 'meta') {
      fullReplacements.set(provider + '_set_budget', 'campaign_set_budget');
      if (budget.totalTool) fullReplacements.set(budget.totalTool, 'campaign_set_budget');
    }
  }
}
for (const provider of AD_GROUP_PROVIDERS) {
  const mapping = adGroupMapping(provider);
  replaceRename(mapping.rename, 'ad_group_rename');
  if (provider !== 'google') standardReplacements.set(mapping.list, 'ad_groups_list');
  if (mapping.statusTool) {
    standardReplacements.set(mapping.statusTool, 'ad_group_set_status');
    fullReplacements.set(mapping.statusTool, 'ad_group_set_status');
  }
  if (mapping.budget) {
    standardReplacements.set(mapping.budget.tool, 'ad_group_set_budget');
    if (mapping.budget.totalTool) standardReplacements.set(mapping.budget.totalTool, 'ad_group_set_budget');
    if (provider !== 'meta') {
      fullReplacements.set(mapping.budget.tool, 'ad_group_set_budget');
      if (mapping.budget.totalTool) fullReplacements.set(mapping.budget.totalTool, 'ad_group_set_budget');
    }
  }
}
for (const provider of AD_PROVIDERS) {
  const mapping = adMapping(provider);
  // Replace provider-specific ad reads in Standard (ads_list supports include_creatives);
  // keep native creative-gallery tools in Full for inline visual cards.
  if (provider !== 'google') standardReplacements.set(mapping.list, 'ads_list');
  if (mapping.creativeTool) standardReplacements.set(mapping.creativeTool, 'ads_list');
  if (mapping.statusTool && mapping.statusInput?.active) {
    standardReplacements.set(mapping.statusTool, 'ad_set_status');
    fullReplacements.set(mapping.statusTool, 'ad_set_status');
  }
}

export function standardCampaignReplacement(name: string): string | undefined {
  return standardReplacements.get(name);
}

export function fullCampaignReplacement(name: string): string | undefined {
  return fullReplacements.get(name);
}
