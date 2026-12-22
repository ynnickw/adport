export interface CampaignBudgetMapping {
  idField: 'campaign_id' | 'object_id';
  amountField: string;
  unit: 'whole' | 'cents' | 'micros';
  extra?: Readonly<Record<string, string>>;
  totalExtra?: Readonly<Record<string, string>>;
}

interface CampaignMapping {
  list: string;
  collection?: 'campaigns' | 'items' | 'rows';
  fields?: readonly [id: string, name: string, status: string];
  activation?: readonly [field: string, value: string];
  budget?: CampaignBudgetMapping;
}

export interface EntityStatusMapping {
  idField: string;
  arrayId?: boolean;
  field: string;
  active: string;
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
}

export interface AdMapping {
  list: string;
  collection?: 'rows' | 'creatives' | 'items';
  fields?: readonly [id: string, name: string, status: string, campaignId: string, adGroupId?: string];
  creativeCard?: boolean;
  requiresCampaignId?: boolean;
  requiresAdGroupId?: boolean;
  statusTool?: string;
  statusInput?: EntityStatusMapping;
}

export const CAMPAIGN_MAPPINGS = {
  apple: { list: 'apple_campaigns', collection: 'campaigns', activation: ['status', 'ENABLED'], budget: { idField: 'campaign_id', amountField: 'daily_budget', unit: 'whole' } },
  ebay: { list: 'ebay_list_campaigns', collection: 'items', fields: ['campaignId', 'campaignName', 'campaignStatus'], activation: ['status', 'active'], budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros' } },
  google: { list: 'google_gaql', collection: 'rows', activation: ['status', 'ENABLED'], budget: { idField: 'campaign_id', amountField: 'daily_budget_micros', unit: 'micros' } },
  gravity: { list: 'gravity_list_campaigns', collection: 'items', fields: ['campaign_id', 'name', 'status'], activation: ['status', 'active'], budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { field: 'daily_budget' }, totalExtra: { field: 'total_budget' } } },
  linkedin: { list: 'linkedin_list_campaigns', budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { budget_type: 'DAILY' }, totalExtra: { budget_type: 'TOTAL' } } },
  meta: { list: 'meta_list_campaigns', collection: 'campaigns', budget: { idField: 'object_id', amountField: 'daily_budget_cents', unit: 'cents' } },
  microsoft: { list: 'microsoft_campaigns', collection: 'campaigns', fields: ['Id', 'Name', 'Status'], activation: ['status', 'Active'], budget: { idField: 'campaign_id', amountField: 'daily_budget', unit: 'whole' } },
  openai: { list: 'openai_list_campaigns', activation: ['status', 'active'], budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { field: 'daily_spend_limit_micros' }, totalExtra: { field: 'lifetime_spend_limit_micros' } } },
  pinterest: { list: 'pinterest_list_campaigns', budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros' } },
  reddit: { list: 'reddit_campaigns', collection: 'campaigns', fields: ['id', 'name', 'configured_status'], activation: ['configured_status', 'ACTIVE'], budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { budget_type: 'DAILY_SPEND' }, totalExtra: { budget_type: 'LIFETIME_SPEND' } } },
  snapchat: { list: 'snapchat_list_campaigns', budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { field: 'daily_budget_micro' }, totalExtra: { field: 'lifetime_spend_cap_micro' } } },
  spotify: { list: 'spotify_list_campaigns' },
  tiktok: { list: 'tiktok_campaigns', collection: 'campaigns', fields: ['campaign_id', 'campaign_name', 'operation_status'], activation: ['operation_status', 'ENABLE'], budget: { idField: 'campaign_id', amountField: 'budget', unit: 'whole' } },
  x: { list: 'x_list_campaigns', fields: ['id', 'name', 'entity_status'], budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { budget_type: 'DAILY' }, totalExtra: { budget_type: 'TOTAL' } } },
} satisfies Record<string, CampaignMapping>;

export const AD_GROUP_MAPPINGS = {
  apple: { list: 'apple_adgroups', collection: 'result', fields: ['id', 'name', 'status', 'campaignId'], statusTool: 'apple_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'status', active: 'ENABLED', paused: 'PAUSED' } },
  google: { list: 'google_gaql', collection: 'rows', statusTool: 'google_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'status', active: 'ENABLED', paused: 'PAUSED' } },
  gravity: { list: 'gravity_ad_groups', collection: 'items', fields: ['id', 'name', 'status', 'campaign_id'], statusTool: 'gravity_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'status', active: 'active', paused: 'paused' } },
  meta: { list: 'meta_list_ad_sets', collection: 'rows', fields: ['id', 'name', 'status', 'campaign_id'], statusTool: 'meta_set_ad_set_status', statusInput: { idField: 'ad_set_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' } },
  microsoft: { list: 'microsoft_ad_groups', collection: 'rows', fields: ['Id', 'Name', 'Status', 'CampaignId'], requiresCampaignId: true, statusTool: 'microsoft_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'status', active: 'Active', paused: 'Paused', requiresCampaignId: true } },
  openai: { list: 'openai_ad_groups', fields: ['id', 'name', 'status', 'campaign_id'], statusTool: 'openai_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'status', active: 'active', paused: 'paused' } },
  pinterest: { list: 'pinterest_ad_groups', collection: 'items', fields: ['id', 'name', 'status', 'campaign_id'], statusTool: 'pinterest_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' } },
  reddit: { list: 'reddit_ad_groups', collection: 'items', fields: ['id', 'name', 'configured_status', 'campaign_id'], statusTool: 'reddit_set_ad_group_status', statusInput: { idField: 'ad_group_id', field: 'configured_status', active: 'ACTIVE', paused: 'PAUSED' } },
  snapchat: { list: 'snapchat_adsquads', collection: 'items', fields: ['id', 'name', 'status', 'campaign_id'], statusTool: 'snapchat_set_adsquad_status', statusInput: { idField: 'ad_squad_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' } },
  spotify: { list: 'spotify_ad_sets', collection: 'ad_sets', fields: ['id', 'name', 'status', 'campaign_id'] },
  tiktok: { list: 'tiktok_ad_groups', collection: 'ad_groups', fields: ['adgroup_id', 'adgroup_name', 'operation_status', 'campaign_id'], statusTool: 'tiktok_set_ad_group_status', statusInput: { idField: 'ad_group_ids', arrayId: true, field: 'operation_status', active: 'ENABLE', paused: 'DISABLE' } },
  x: { list: 'x_list_line_items', fields: ['id', 'name', 'entity_status', 'campaign_id'], statusTool: 'x_set_line_item_status', statusInput: { idField: 'line_item_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' } },
} satisfies Record<string, AdGroupMapping>;

export const AD_MAPPINGS = {
  apple: { list: 'apple_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, statusTool: 'apple_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'ENABLED', paused: 'PAUSED' } },
  ebay: { list: 'ebay_ads', collection: 'items', fields: ['adId', 'listingId', 'status', 'campaignId'], requiresCampaignId: true },
  google: { list: 'google_gaql', collection: 'rows', statusTool: 'google_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'ENABLED', paused: 'PAUSED', requiresAdGroupId: true } },
  gravity: { list: 'gravity_ads', collection: 'items', fields: ['id', 'title', 'status', 'campaign_id', 'ad_group_id'], requiresAdGroupId: true, statusTool: 'gravity_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'active', paused: 'paused' } },
  meta: { list: 'meta_list_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, statusTool: 'meta_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' } },
  microsoft: { list: 'microsoft_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, requiresCampaignId: true, requiresAdGroupId: true },
  openai: { list: 'openai_ads', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], statusTool: 'openai_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'active', paused: 'paused' } },
  pinterest: { list: 'pinterest_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, statusTool: 'pinterest_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' } },
  reddit: { list: 'reddit_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, statusTool: 'reddit_set_ad_status', statusInput: { idField: 'ad_id', field: 'configured_status', active: 'ACTIVE', paused: 'PAUSED' } },
  snapchat: { list: 'snapchat_ads', collection: 'items', fields: ['id', 'name', 'status', 'campaign_id', 'ad_squad_id'], statusTool: 'snapchat_set_ad_status', statusInput: { idField: 'ad_id', field: 'status', active: 'ACTIVE', paused: 'PAUSED' } },
  spotify: { list: 'spotify_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true },
  tiktok: { list: 'tiktok_ads', collection: 'creatives', fields: ['id', 'name', 'status', 'campaign_id', 'ad_group_id'], creativeCard: true, statusTool: 'tiktok_set_ad_status', statusInput: { idField: 'ad_ids', arrayId: true, field: 'operation_status', active: 'ENABLE', paused: 'DISABLE' } },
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
for (const provider of CAMPAIGN_PROVIDERS) {
  if (provider !== 'google') standardReplacements.set(campaignMapping(provider).list, 'campaigns_list');
  if (provider !== 'linkedin') {
    standardReplacements.set(provider + '_set_campaign_status', 'campaign_set_status');
    fullReplacements.set(provider + '_set_campaign_status', 'campaign_set_status');
  }
  // meta_set_budget also covers ad-set budgets, so it stays alongside the shared tool.
  if (provider !== 'meta' && campaignMapping(provider).budget) {
    standardReplacements.set(provider + '_set_budget', 'campaign_set_budget');
    fullReplacements.set(provider + '_set_budget', 'campaign_set_budget');
  }
}
for (const provider of AD_GROUP_PROVIDERS) {
  const mapping = adGroupMapping(provider);
  if (provider !== 'google') standardReplacements.set(mapping.list, 'ad_groups_list');
  if (mapping.statusTool) {
    standardReplacements.set(mapping.statusTool, 'ad_group_set_status');
    fullReplacements.set(mapping.statusTool, 'ad_group_set_status');
  }
}
for (const provider of AD_PROVIDERS) {
  const mapping = adMapping(provider);
  // Keep native creative-card ad reads available in Standard/Full for rich visual previews.
  if (provider !== 'google' && !mapping.creativeCard) standardReplacements.set(mapping.list, 'ads_list');
  if (mapping.statusTool) {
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
