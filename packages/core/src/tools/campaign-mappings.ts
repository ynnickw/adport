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

export const CAMPAIGN_MAPPINGS = {
  amazon: { list: 'amazon_list_campaigns', collection: 'campaigns', fields: ['campaignId', 'name', 'state'], activation: ['status', 'ENABLED'], budget: { idField: 'campaign_id', amountField: 'daily_budget', unit: 'whole' } },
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
  unity: { list: 'unity_list_campaigns', collection: 'items', fields: ['campaign_id', 'name', 'status'], activation: ['status', 'active'], budget: { idField: 'campaign_id', amountField: 'daily_budget_micros', unit: 'micros' } },
  x: { list: 'x_list_campaigns', fields: ['id', 'name', 'entity_status'], budget: { idField: 'campaign_id', amountField: 'budget_micros', unit: 'micros', extra: { budget_type: 'DAILY' }, totalExtra: { budget_type: 'TOTAL' } } },
} satisfies Record<string, CampaignMapping>;

export type CampaignProvider = keyof typeof CAMPAIGN_MAPPINGS;
export const CAMPAIGN_PROVIDERS: readonly CampaignProvider[] = Object.keys(CAMPAIGN_MAPPINGS) as CampaignProvider[];

export function campaignMapping(provider: CampaignProvider): CampaignMapping {
  return CAMPAIGN_MAPPINGS[provider];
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

export function standardCampaignReplacement(name: string): string | undefined {
  return standardReplacements.get(name);
}

export function fullCampaignReplacement(name: string): string | undefined {
  return fullReplacements.get(name);
}
