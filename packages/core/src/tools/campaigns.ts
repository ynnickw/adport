import { z } from 'zod';
import { creativeSchema, type Creative } from '../creatives.js';
import { AdportError } from '../errors.js';
import type { Account, AdProvider, WriteOperation } from '../provider.js';
import { entityName } from '../rename.js';
import {
  adGroupMapping,
  adMapping,
  campaignMapping,
  type AdEntityProvider,
  type AdGroupProvider,
  type CampaignProvider,
  type EntityStatusMapping,
  type RenameMapping,
} from './campaign-mappings.js';
import { defineTool, type ToolContext, type ToolRegistry, type AnyToolDefinition } from './registry.js';
import { guardedWriteTool } from './write.js';

const id = z.string().min(1).max(200);
const campaign = z.object({
  id,
  name: z.string().nullable(),
  status: z.string().nullable().describe('Configured status reported by the provider.'),
});
const campaignsOutput = z.object({
  provider: z.string(),
  account_id: id,
  campaigns: z.array(campaign),
  truncated: z.boolean(),
});
const adGroup = z.object({
  id,
  name: z.string().nullable(),
  status: z.string().nullable().describe('Configured status reported by the provider.'),
  campaign_id: z.string().nullable(),
});
const adGroupsOutput = z.object({
  provider: z.string(),
  account_id: id,
  ad_groups: z.array(adGroup),
  truncated: z.boolean(),
});
const adItem = z.object({
  id,
  name: z.string().nullable(),
  status: z.string().nullable().describe('Configured status reported by the provider.'),
  campaign_id: z.string().nullable(),
  ad_group_id: z.string().nullable(),
});
const adsOutput = z.object({
  provider: z.string(),
  account_id: id,
  ads: z.array(adItem),
  creatives: z.array(creativeSchema).optional(),
  truncated: z.boolean(),
});
const record = z.record(z.string(), z.unknown());
const rows = z.array(record);
const entityId = z.union([id, z.number().int().nonnegative().safe()]).transform(value => String(value));
const defaultFields = ['id', 'name', 'status'] as const;
const catalog = { category: 'campaigns', exposure: 'standard' } as const;
const numericId = /^\d+$/;

function parseOptionalId(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = entityId.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function campaignRead(provider: CampaignProvider, accountId: string, limit: number) {
  if (provider === 'google') return {
    customer_id: accountId,
    resource: 'campaign',
    fields: ['campaign.id', 'campaign.name', 'campaign.status'],
    order_by: ['campaign.id ASC'],
    limit: limit + 1,
  };
  return { account_id: accountId, ...(provider === 'apple' || provider === 'meta' ? { limit: limit + 1 } : {}) };
}

function adGroupRead(provider: AdGroupProvider, accountId: string, limit: number, campaignId?: string) {
  if (provider === 'google') {
    if (campaignId && !numericId.test(campaignId)) {
      throw new AdportError('INVALID_INPUT', 'Google campaign_id must be a positive integer string.');
    }
    return {
      customer_id: accountId,
      resource: 'ad_group',
      fields: ['ad_group.id', 'ad_group.name', 'ad_group.status', 'campaign.id'],
      ...(campaignId ? { where: [`campaign.id = ${campaignId}`] } : {}),
      order_by: ['ad_group.id ASC'],
      limit: limit + 1,
    };
  }
  if (provider === 'meta') return { account_id: accountId, limit: Math.min(limit + 1, 200), ...(campaignId ? { campaign_id: campaignId } : {}) };
  if (provider === 'tiktok') return { account_id: accountId, page: 1, page_size: Math.min(limit + 1, 1000), ...(campaignId ? { campaign_ids: [campaignId] } : {}) };
  if (provider === 'apple') return {
    account_id: accountId, offset: 0, limit: Math.min(limit + 1, 1000),
    ...(campaignId ? { filters: [{ field: 'campaignId', operator: 'EQUALS', value: [campaignId] }] } : {}),
  };
  if (provider === 'microsoft') {
    if (!campaignId) throw new AdportError('INVALID_INPUT', 'Microsoft ad_groups_list requires campaign_id.');
    return { account_id: accountId, campaign_id: campaignId };
  }
  if (provider === 'reddit') return { account_id: accountId, page_size: Math.min(limit + 1, 100), ...(campaignId ? { campaign_id: campaignId } : {}) };
  if (provider === 'snapchat') return { account_id: accountId, limit: Math.min(limit + 1, 1000), ...(campaignId ? { campaign_id: campaignId } : {}) };
  if (provider === 'spotify') return { account_id: accountId, limit: Math.min(limit + 1, 50), offset: 0, ...(campaignId ? { campaign_ids: [campaignId] } : {}) };
  if (provider === 'pinterest') return { account_id: accountId, page_size: Math.min(limit + 1, 250), ...(campaignId ? { campaign_ids: [campaignId] } : {}) };
  if (provider === 'x') return { account_id: accountId };
  return { account_id: accountId, ...(campaignId ? { campaign_id: campaignId } : {}) };
}

function adRead(provider: AdEntityProvider, accountId: string, limit: number, campaignId?: string, adGroupId?: string, includeCreatives = false) {
  if (provider === 'google') {
    if (campaignId && !numericId.test(campaignId)) {
      throw new AdportError('INVALID_INPUT', 'Google campaign_id must be a positive integer string.');
    }
    if (adGroupId && !numericId.test(adGroupId)) {
      throw new AdportError('INVALID_INPUT', 'Google ad_group_id must be a positive integer string.');
    }
    if (includeCreatives) {
      return {
        account_id: accountId,
        ...(campaignId ? { campaign_id: campaignId } : {}),
        ...(adGroupId ? { ad_group_id: adGroupId } : {}),
        limit: Math.min(limit, 200),
      };
    }
    const where: string[] = [];
    if (campaignId) where.push(`campaign.id = ${campaignId}`);
    if (adGroupId) where.push(`ad_group.id = ${adGroupId}`);
    return {
      customer_id: accountId,
      resource: 'ad_group_ad',
      fields: ['ad_group_ad.ad.id', 'ad_group_ad.ad.name', 'ad_group_ad.status', 'campaign.id', 'ad_group.id'],
      ...(where.length ? { where } : {}),
      order_by: ['ad_group_ad.ad.id ASC'],
      limit: limit + 1,
    };
  }
  if (provider === 'meta') return {
    account_id: accountId, limit: Math.min(limit + 1, 200),
    ...(campaignId ? { campaign_id: campaignId } : {}),
    ...(adGroupId ? { ad_set_id: adGroupId } : {}),
  };
  if (provider === 'tiktok') return {
    account_id: accountId, page: 1, page_size: Math.min(limit + 1, 1000),
    ...(adGroupId ? { ad_group_ids: [adGroupId] } : {}),
  };
  if (provider === 'apple') {
    const filters: Array<{ field: string; operator: 'EQUALS'; value: string[] }> = [];
    if (campaignId) filters.push({ field: 'campaignId', operator: 'EQUALS', value: [campaignId] });
    if (adGroupId) filters.push({ field: 'adGroupId', operator: 'EQUALS', value: [adGroupId] });
    return { account_id: accountId, offset: 0, limit: Math.min(limit + 1, 1000), ...(filters.length ? { filters } : {}) };
  }
  if (provider === 'microsoft') {
    if (!campaignId || !adGroupId) throw new AdportError('INVALID_INPUT', 'Microsoft ads_list requires both campaign_id and ad_group_id.');
    return { account_id: accountId, campaign_id: campaignId, ad_group_id: adGroupId, limit: Math.min(limit + 1, 200),
      ad_types: ['ResponsiveSearch', 'ResponsiveAd', 'DynamicSearch', 'ExpandedText', 'AppInstall', 'Product'] };
  }
  if (provider === 'linkedin') {
    if (adGroupId) throw new AdportError('INVALID_INPUT', 'LinkedIn has no ad groups. Filter ads_list by campaign_id.');
    return { account_id: accountId, page_size: Math.min(limit, 100), include_media: includeCreatives, ...(campaignId ? { campaign_ids: [campaignId] } : {}) };
  }
  if (provider === 'x') {
    if (!adGroupId) throw new AdportError('INVALID_INPUT', 'X ads_list requires ad_group_id, the line item ID.');
    return { account_id: accountId, line_item_id: adGroupId, count: Math.min(limit + 1, 200) };
  }
  if (provider === 'reddit') return {
    account_id: accountId, include_post_details: includeCreatives, page_size: Math.min(limit + 1, 50),
    ...(campaignId ? { campaign_ids: [campaignId] } : {}),
    ...(adGroupId ? { ad_group_ids: [adGroupId] } : {}),
  };
  if (provider === 'snapchat') return { account_id: accountId, limit: Math.min(limit + 1, 1000), ...(adGroupId ? { ad_squad_id: adGroupId } : {}) };
  if (provider === 'spotify') return { account_id: accountId, limit: Math.min(limit + 1, 50), offset: 0, ...(adGroupId ? { ad_set_ids: [adGroupId] } : {}) };
  if (provider === 'pinterest') return {
    account_id: accountId, include_pin_details: includeCreatives, page_size: Math.min(limit + 1, includeCreatives ? 50 : 250),
    ...(campaignId ? { campaign_ids: [campaignId] } : {}),
    ...(adGroupId ? { ad_group_ids: [adGroupId] } : {}),
  };
  if (provider === 'gravity') {
    if (!adGroupId) throw new AdportError('INVALID_INPUT', 'Gravity ads_list requires ad_group_id.');
    return { account_id: accountId, ad_group_id: adGroupId };
  }
  if (provider === 'ebay') {
    if (!campaignId) throw new AdportError('INVALID_INPUT', 'eBay ads_list requires campaign_id.');
    return { account_id: accountId, campaign_id: campaignId, limit: Math.min(limit + 1, 500) };
  }
  return { account_id: accountId, ...(adGroupId ? { ad_group_id: adGroupId } : {}) };
}

export function nativeDelegatedProvider(provider: AdProvider, toolName: string, payload: Record<string, unknown>,
  check: () => Promise<void> = async () => {}): AdProvider {
  // The policy engine signs and audits the shared operation. The provider plans
  // the exact native action under the same account and approval.
  const native = (operation: WriteOperation): WriteOperation => ({ ...operation, tool: toolName, payload });
  return {
    id: provider.id,
    capabilities: () => provider.capabilities(),
    listAccounts: () => provider.listAccounts(),
    report: query => provider.report(query),
    previewWrite: async (operation, guard) => { await check(); return provider.previewWrite(native(operation), guard); },
    applyWrite: async (operation, guard) => { await check(); return provider.applyWrite(native(operation), guard); },
  };
}

function nativeEntityStatusProvider(registry: ToolRegistry, provider: AdProvider, source: string,
  toolName: string, mapping: EntityStatusMapping, accountId: string, targetId: string,
  status: 'active' | 'paused', parents: { campaign_id?: string; ad_group_id?: string } = {}): AdProvider {
  if (mapping.requiresCampaignId && !parents.campaign_id) {
    throw new AdportError('INVALID_INPUT', `${source} requires campaign_id for this status change.`);
  }
  if (mapping.requiresAdGroupId && !parents.ad_group_id) {
    throw new AdportError('INVALID_INPUT', `${source} requires ad_group_id for this status change.`);
  }
  if (status === 'active' && !mapping.active) {
    throw new AdportError('INVALID_INPUT', `Use ${toolName} for activation with explicit advertiser consent.`);
  }
  const definition = registry.get(toolName);
  const rawInput: Record<string, unknown> = {
    account_id: accountId,
    [mapping.idField]: mapping.arrayId ? [targetId] : targetId,
    [mapping.field]: status === 'active' ? mapping.active : mapping.paused,
    ...(mapping.requiresCampaignId && parents.campaign_id ? { campaign_id: parents.campaign_id } : {}),
    ...(mapping.requiresAdGroupId && parents.ad_group_id ? { ad_group_id: parents.ad_group_id } : {}),
  };
  const nativeInput = definition.input.safeParse(rawInput);
  if (!nativeInput.success || nativeInput.data.account_id !== accountId || definition.namespace !== source || definition.annotations.readOnly !== false) {
    const reason = nativeInput.success ? '' : ` ${nativeInput.error.issues[0]?.message ?? ''}`;
    throw new AdportError('INVALID_INPUT', `Invalid status update input for ${source}.${reason}`);
  }
  const { account_id: _accountId, pending_operation_id: _pending, ...payload } = nativeInput.data;
  return nativeDelegatedProvider(provider, toolName, payload);
}

/** Every platform changes a name through one native tool; its own rules for names apply. */
function renameProvider(registry: ToolRegistry, provider: AdProvider, source: string, mapping: RenameMapping,
  accountId: string, targetId: string, name: string, campaignId?: string): AdProvider {
  if (mapping.requiresCampaignId && !campaignId) throw new AdportError('INVALID_INPUT', `${source} requires campaign_id to rename an ad group.`);
  const definition = registry.get(mapping.tool);
  const nativeInput = definition.input.safeParse({
    account_id: accountId, [mapping.idField]: targetId, name,
    ...(mapping.requiresCampaignId ? { campaign_id: campaignId } : {}),
  });
  if (!nativeInput.success || nativeInput.data.account_id !== accountId || definition.namespace !== source || definition.annotations.readOnly !== false) {
    const reason = nativeInput.success ? '' : ` ${nativeInput.error.issues[0]?.message ?? ''}`;
    throw new AdportError('INVALID_INPUT', `This name or ID is not valid on ${source}.${reason}`);
  }
  const { account_id: _accountId, pending_operation_id: _pending, ...payload } = nativeInput.data;
  return nativeDelegatedProvider(provider, mapping.tool, payload);
}

export function adGroupStatusProvider(registry: ToolRegistry, provider: AdProvider, source: AdGroupProvider,
  accountId: string, adGroupId: string, status: 'active' | 'paused', campaignId?: string): AdProvider {
  const mapping = adGroupMapping(source);
  if (!mapping.statusTool || !mapping.statusInput) {
    throw new AdportError('INVALID_INPUT', `Ad-group status changes are unavailable for ${source}.`);
  }
  return nativeEntityStatusProvider(registry, provider, source, mapping.statusTool, mapping.statusInput, accountId, adGroupId, status, { campaign_id: campaignId });
}

export function adStatusProvider(registry: ToolRegistry, provider: AdProvider, source: AdEntityProvider,
  accountId: string, adId: string, status: 'active' | 'paused', adGroupId?: string, campaignId?: string): AdProvider {
  const mapping = adMapping(source);
  if (!mapping.statusTool || !mapping.statusInput) {
    throw new AdportError('INVALID_INPUT', `Ad status changes are unavailable for ${source}.`);
  }
  return nativeEntityStatusProvider(registry, provider, source, mapping.statusTool, mapping.statusInput, accountId, adId, status, { campaign_id: campaignId, ad_group_id: adGroupId });
}

// Meta budgets use the currency's minimum unit. These currencies have offset 1,
// so "whole units x 100" would set a budget 100x too high.
const META_OFFSET_ONE_CURRENCIES = new Set(['CLP', 'COP', 'CRC', 'HUF', 'IDR', 'ISK', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);

/** Lets a set of changes read each account list once. */
export type AccountReader = () => Promise<Account[]>;

async function assertCentCurrency(accounts: AccountReader, accountId: string, fallbackTool: 'meta_set_budget' | 'meta_set_lifetime_budget' = 'meta_set_budget'): Promise<void> {
  const normalized = accountId.replace(/^act_/, '');
  const account = (await accounts()).find(entry => entry.id.replace(/^act_/, '') === normalized);
  const currency = account?.currency?.toUpperCase();
  let decimals: number | undefined;
  try {
    decimals = currency ? new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits : undefined;
  } catch { decimals = undefined; }
  if (!currency || decimals !== 2 || META_OFFSET_ONE_CURRENCIES.has(currency)) {
    const field = fallbackTool === 'meta_set_lifetime_budget' ? 'lifetime_budget_cents' : 'daily_budget_cents';
    throw new AdportError('INVALID_INPUT', `Shared budget tools cannot convert Meta budgets for account ${accountId}`
      + (currency ? ` (currency ${currency})` : ' (currency unknown)')
      + `. Use ${fallbackTool} with ${field} in the currency's minimum unit.`);
  }
}

export function nativeStatusProvider(registry: ToolRegistry, provider: AdProvider, source: CampaignProvider,
  accountId: string, campaignId: string, status: 'active' | 'paused'): AdProvider {
  if (source === 'linkedin' && status === 'active') {
    throw new AdportError('INVALID_INPUT', 'Use linkedin_set_campaign_status for activation with explicit advertiser consent.');
  }
  const action = provider.standardActions?.().pauseCampaign?.(accountId, campaignId);
  if (action?.tool !== source + '_set_campaign_status') {
    throw new AdportError('INVALID_INPUT', 'Campaign status changes are unavailable on this provider connection.');
  }
  const definition = registry.get(action.tool);
  const [field, value] = campaignMapping(source).activation ?? ['status', 'ACTIVE'];
  const nativeInput = definition.input.safeParse({ ...action.input, ...(status === 'active' ? { [field]: value } : {}) });
  if (!nativeInput.success || nativeInput.data.account_id !== accountId || definition.namespace !== source || definition.annotations.readOnly !== false) {
    throw new AdportError('INVALID_INPUT', 'Invalid account or campaign ID for ' + source + '.');
  }
  const { account_id: _accountId, pending_operation_id: _pending, ...payload } = nativeInput.data;
  return nativeDelegatedProvider(provider, action.tool, payload);
}

function convertBudgetAmount(amount: number, unit: 'whole' | 'cents' | 'micros', source: string,
  fieldName: 'daily_budget' | 'total_budget'): number {
  if (unit === 'whole') return amount;
  if (unit === 'cents') {
    const scaled = amount * 100;
    const rounded = Math.round(scaled);
    if (Math.abs(scaled - rounded) > 1e-6 || !Number.isSafeInteger(rounded) || rounded < 1) {
      throw new AdportError('INVALID_INPUT', `${source} ${fieldName} must be in whole cents (e.g. 25.50).`);
    }
    return rounded;
  }
  const scaled = amount * 1_000_000;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) > 1e-3 || !Number.isSafeInteger(rounded) || rounded < 1) {
    throw new AdportError('INVALID_INPUT', `${source} ${fieldName} must convert cleanly to positive integer micros.`);
  }
  return rounded;
}

export function nativeBudgetProvider(registry: ToolRegistry, provider: AdProvider, source: CampaignProvider,
  accountId: string, campaignId: string, input: { daily_budget?: number; total_budget?: number },
  accounts: AccountReader = () => provider.listAccounts()): AdProvider {
  const budget = campaignMapping(source).budget;
  if (!budget) {
    throw new AdportError('INVALID_INPUT', `Shared campaign budget updates are unavailable for ${source}.`);
  }
  const hasDaily = input.daily_budget !== undefined;
  const hasTotal = input.total_budget !== undefined;
  if (hasDaily === hasTotal) {
    throw new AdportError('INVALID_INPUT', 'Provide exactly one of daily_budget or total_budget.');
  }
  const extra = hasTotal ? budget.totalExtra : budget.extra;
  if (hasTotal && !extra && !budget.totalTool && !budget.preservesType) {
    throw new AdportError('INVALID_INPUT', `Total/lifetime campaign budgets are unavailable via campaign_set_budget for ${source}; provide daily_budget instead.`);
  }
  const amount = hasTotal ? input.total_budget! : input.daily_budget!;
  const fieldName = hasTotal ? 'total_budget' : 'daily_budget';
  const toolName = hasTotal && budget.totalTool ? budget.totalTool : source + '_set_budget';
  const amountField = hasTotal && budget.totalAmountField ? budget.totalAmountField : budget.amountField;
  const definition = registry.get(toolName);
  const converted = convertBudgetAmount(amount, budget.unit, source, fieldName);
  const nativeInput = definition.input.safeParse({
    account_id: accountId,
    [budget.idField]: campaignId,
    [amountField]: converted,
    ...extra,
  });
  if (!nativeInput.success || nativeInput.data.account_id !== accountId || definition.namespace !== source || definition.annotations.readOnly !== false) {
    const reason = nativeInput.success ? '' : ` ${nativeInput.error.issues[0]?.message ?? ''}`;
    throw new AdportError('INVALID_INPUT', `Invalid campaign budget input for ${source}.${reason}`);
  }
  const { account_id: _accountId, pending_operation_id: _pending, ...payload } = nativeInput.data;
  const fallbackTool = toolName === 'meta_set_lifetime_budget' ? 'meta_set_lifetime_budget' : 'meta_set_budget';
  return nativeDelegatedProvider(provider, toolName, payload,
    budget.unit === 'cents' ? () => assertCentCurrency(accounts, accountId, fallbackTool) : undefined);
}

export function nativeAdGroupBudgetProvider(registry: ToolRegistry, provider: AdProvider, source: AdGroupProvider,
  accountId: string, adGroupId: string, input: { daily_budget?: number; total_budget?: number },
  accounts: AccountReader = () => provider.listAccounts()): AdProvider {
  const budget = adGroupMapping(source).budget;
  if (!budget) {
    throw new AdportError('INVALID_INPUT', `Shared ad-group budget updates are unavailable for ${source}.`);
  }
  const hasDaily = input.daily_budget !== undefined;
  const hasTotal = input.total_budget !== undefined;
  if (hasDaily === hasTotal) {
    throw new AdportError('INVALID_INPUT', 'Provide exactly one of daily_budget or total_budget.');
  }
  const extra = hasTotal ? budget.totalExtra : budget.extra;
  if (hasTotal && !extra && !budget.totalTool && !budget.preservesType) {
    throw new AdportError('INVALID_INPUT', `Total/lifetime ad-group budgets are unavailable via ad_group_set_budget for ${source}; provide daily_budget instead.`);
  }
  const amount = hasTotal ? input.total_budget! : input.daily_budget!;
  const fieldName = hasTotal ? 'total_budget' : 'daily_budget';
  const toolName = hasTotal && budget.totalTool ? budget.totalTool : budget.tool;
  const amountField = hasTotal && budget.totalAmountField ? budget.totalAmountField : budget.amountField;
  const definition = registry.get(toolName);
  const converted = convertBudgetAmount(amount, budget.unit, source, fieldName);
  const nativeInput = definition.input.safeParse({
    account_id: accountId,
    [budget.idField]: adGroupId,
    [amountField]: converted,
    ...extra,
  });
  if (!nativeInput.success || nativeInput.data.account_id !== accountId || definition.namespace !== source || definition.annotations.readOnly !== false) {
    const reason = nativeInput.success ? '' : ` ${nativeInput.error.issues[0]?.message ?? ''}`;
    throw new AdportError('INVALID_INPUT', `Invalid ad-group budget input for ${source}.${reason}`);
  }
  const { account_id: _accountId, pending_operation_id: _pending, ...payload } = nativeInput.data;
  const fallbackTool = toolName === 'meta_set_lifetime_budget' ? 'meta_set_lifetime_budget' : 'meta_set_budget';
  return nativeDelegatedProvider(provider, toolName, payload,
    budget.unit === 'cents' ? () => assertCentCurrency(accounts, accountId, fallbackTool) : undefined);
}

export function campaignTools(registry: ToolRegistry, sources: readonly CampaignProvider[],
  writeSources: readonly CampaignProvider[],
  budgetSources: readonly CampaignProvider[] = writeSources.filter(id => Boolean(campaignMapping(id).budget)),
  renameSources: readonly CampaignProvider[] = writeSources): AnyToolDefinition[] {
  if (!sources.length) return [];

  const tools = [defineTool({
    name: 'campaigns_list', namespace: 'campaigns', sourceProviders: sources, catalog,
    description: 'List campaign IDs, names and configured status for one provider and ad account. A truncated result may omit campaigns.',
    input: z.strictObject({
      provider: z.enum(sources),
      account_id: id,
      limit: z.number().int().min(1).max(500).default(100),
    }),
    output: campaignsOutput,
    presentation: 'records',
    annotations: { readOnly: true, openWorld: true },
    async handler({ provider, account_id, limit }, ctx) {
      ctx.providers.get(provider);
      const mapping = campaignMapping(provider);
      const tool = registry.get(mapping.list);
      if (tool.namespace !== provider || !tool.annotations.readOnly) {
        throw new AdportError('INVALID_INPUT', 'Campaign listing is unavailable on this provider connection.');
      }
      const result = await registry.call(tool.name, campaignRead(provider, account_id, limit), ctx);
      const resultRecord = record.safeParse(result).data;
      const data = rows.safeParse(mapping.collection ? resultRecord?.[mapping.collection] : result);
      if (!data.success) throw new AdportError('PROVIDER_ERROR', 'The provider returned an invalid campaign list.');
      const [idField, nameField, statusField] = mapping.fields ?? defaultFields;
      const campaigns = data.data.slice(0, limit).map(row => {
        const entry = provider === 'google' ? record.safeParse(row.campaign).data : row;
        const parsed = entityId.safeParse(entry?.[idField]);
        if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'The provider returned a campaign without a valid ID.');
        const name = entry?.[nameField], status = entry?.[statusField];
        return { id: parsed.data, name: typeof name === 'string' ? name : null, status: typeof status === 'string' ? status : null };
      });
      return {
        provider, account_id, campaigns,
        // TikTok's native list returns only the first 100 campaigns.
        truncated: resultRecord?.truncated === true || data.data.length > limit || (provider === 'tiktok' && data.data.length >= 100),
      };
    },
  })];
  if (writeSources.length) tools.push(guardedWriteTool({
    name: 'campaign_set_status', namespace: 'campaigns', sourceProviders: writeSources, catalog,
    description: 'Pause or activate one campaign.',
    provider: 'campaigns', kind: 'update', openWorld: true,
    payload: z.strictObject({
      provider: z.enum(writeSources),
      account_id: id,
      campaign_id: id,
      status: z.enum(['paused', 'active']),
    }),
    contextTarget(ctx, input) {
      return { accountId: input.account_id, provider: nativeStatusProvider(registry, ctx.providers.get(input.provider),
        input.provider, input.account_id, input.campaign_id, input.status) };
    },
  }));
  if (budgetSources.length) tools.push(guardedWriteTool({
    name: 'campaign_set_budget', namespace: 'campaigns', sourceProviders: budgetSources, catalog,
    description: 'Update a campaign’s daily or total/lifetime budget in whole account currency units. Some providers support daily budgets only.',
    provider: 'campaigns', kind: 'update', openWorld: true,
    payload: z.strictObject({
      provider: z.enum(budgetSources),
      account_id: id,
      campaign_id: id,
      daily_budget: z.number().positive().finite().optional().describe('Daily budget in whole account currency units (e.g. 50 for 50.00). Provide either daily_budget or total_budget.'),
      total_budget: z.number().positive().finite().optional().describe('Total/lifetime budget in whole account currency units (where supported by the provider). Provide either daily_budget or total_budget.'),
    }),
    contextTarget(ctx, input) {
      return { accountId: input.account_id, provider: nativeBudgetProvider(registry, ctx.providers.get(input.provider),
        input.provider, input.account_id, input.campaign_id, input) };
    },
  }));
  if (renameSources.length) tools.push(guardedWriteTool({
    name: 'campaign_rename', namespace: 'campaigns', sourceProviders: renameSources, catalog,
    description: 'Rename one campaign. Nothing else changes.',
    provider: 'campaigns', kind: 'update', openWorld: true,
    payload: z.strictObject({ provider: z.enum(renameSources), account_id: id, campaign_id: id, name: entityName(1000) }),
    contextTarget(ctx, input) {
      return { accountId: input.account_id, provider: renameProvider(registry, ctx.providers.get(input.provider), input.provider,
        campaignMapping(input.provider).rename, input.account_id, input.campaign_id, input.name) };
    },
  }));
  return tools;
}

export function adGroupTools(registry: ToolRegistry, sources: readonly AdGroupProvider[],
  writeSources: readonly AdGroupProvider[],
  budgetSources: readonly AdGroupProvider[] = writeSources.filter(id => Boolean(adGroupMapping(id).budget)),
  renameSources: readonly AdGroupProvider[] = writeSources): AnyToolDefinition[] {
  const tools: AnyToolDefinition[] = [];
  if (sources.length) tools.push(defineTool({
    name: 'ad_groups_list', namespace: 'campaigns', sourceProviders: sources, catalog,
    description: 'List ad groups, ad sets, ad squads or line items (ID, name, status, campaign ID) for one provider and ad account. Some providers require campaign_id.',
    input: z.strictObject({
      provider: z.enum(sources),
      account_id: id,
      campaign_id: id.optional().describe('Filter to one campaign (required by providers that scope ad groups by campaign).'),
      limit: z.number().int().min(1).max(500).default(100),
    }),
    output: adGroupsOutput,
    presentation: 'records',
    annotations: { readOnly: true, openWorld: true },
    async handler({ provider, account_id, campaign_id, limit }, ctx) {
      ctx.providers.get(provider);
      const mapping = adGroupMapping(provider);
      const tool = registry.get(mapping.list);
      if (tool.namespace !== provider || !tool.annotations.readOnly) {
        throw new AdportError('INVALID_INPUT', 'Ad-group listing is unavailable on this provider connection.');
      }
      const result = await registry.call(tool.name, adGroupRead(provider, account_id, limit, campaign_id), ctx);
      const resultRecord = record.safeParse(result).data;
      const data = rows.safeParse(mapping.collection ? resultRecord?.[mapping.collection] : result);
      if (!data.success) throw new AdportError('PROVIDER_ERROR', 'The provider returned an invalid ad-group list.');
      const [idField, nameField, statusField, campaignField] = mapping.fields ?? ['id', 'name', 'status', 'campaign_id'];
      const filtered = provider === 'x' && campaign_id
        ? data.data.filter(row => parseOptionalId(row[campaignField]) === campaign_id)
        : data.data;
      const ad_groups = filtered.slice(0, limit).map(row => {
        if (provider === 'google') {
          const entry = record.safeParse(row.adGroup ?? row.ad_group).data;
          const camp = record.safeParse(row.campaign).data;
          const parsed = entityId.safeParse(entry?.id);
          if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'The provider returned an ad group without a valid ID.');
          return {
            id: parsed.data,
            name: typeof entry?.name === 'string' ? entry.name : null,
            status: typeof entry?.status === 'string' ? entry.status : null,
            campaign_id: parseOptionalId(camp?.id) ?? campaign_id ?? null,
          };
        }
        const parsed = entityId.safeParse(row[idField]);
        if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'The provider returned an ad group without a valid ID.');
        // Spotify keeps the on/off switch of an ad set apart from its review status.
        const name = row[nameField], status = provider === 'spotify' && row.delivery === 'OFF' ? row.delivery : row[statusField];
        return {
          id: parsed.data,
          name: typeof name === 'string' ? name : null,
          status: typeof status === 'string' ? status : null,
          campaign_id: parseOptionalId(row[campaignField]) ?? campaign_id ?? null,
        };
      });
      const providerTruncated = resultRecord?.truncated === true;
      return { provider, account_id, ad_groups, truncated: providerTruncated || filtered.length > limit };
    },
  }));
  if (writeSources.length) tools.push(guardedWriteTool({
    name: 'ad_group_set_status', namespace: 'campaigns', sourceProviders: writeSources, catalog,
    description: 'Pause or activate one ad group, ad set, ad squad or line item. Some providers require campaign_id.',
    provider: 'campaigns', kind: 'update', openWorld: true,
    payload: z.strictObject({
      provider: z.enum(writeSources),
      account_id: id,
      ad_group_id: id,
      campaign_id: id.optional().describe('Parent campaign ID (required by providers that scope ad-group updates by campaign).'),
      status: z.enum(['paused', 'active']),
    }),
    contextTarget(ctx, input) {
      return { accountId: input.account_id, provider: adGroupStatusProvider(registry, ctx.providers.get(input.provider), input.provider,
        input.account_id, input.ad_group_id, input.status, input.campaign_id) };
    },
  }));
  if (budgetSources.length) tools.push(guardedWriteTool({
    name: 'ad_group_set_budget', namespace: 'campaigns', sourceProviders: budgetSources, catalog,
    description: 'Update an ad group, ad set, ad squad or line item budget in whole account currency units. Provide either daily_budget or total_budget; providers that preserve the existing budget schedule apply the amount to the configured schedule.',
    provider: 'campaigns', kind: 'update', openWorld: true,
    payload: z.strictObject({
      provider: z.enum(budgetSources),
      account_id: id,
      ad_group_id: id,
      daily_budget: z.number().positive().finite().optional().describe('Daily budget in whole account currency units (e.g. 25 for 25.00). Provide either daily_budget or total_budget.'),
      total_budget: z.number().positive().finite().optional().describe('Total/lifetime budget in whole account currency units (where supported by the provider). Provide either daily_budget or total_budget.'),
    }),
    contextTarget(ctx, input) {
      return { accountId: input.account_id, provider: nativeAdGroupBudgetProvider(registry, ctx.providers.get(input.provider),
        input.provider, input.account_id, input.ad_group_id, input) };
    },
  }));
  if (renameSources.length) tools.push(guardedWriteTool({
    name: 'ad_group_rename', namespace: 'campaigns', sourceProviders: renameSources, catalog,
    description: 'Rename one ad group, ad set, ad squad or line item. Nothing else changes. Some providers require campaign_id.',
    provider: 'campaigns', kind: 'update', openWorld: true,
    payload: z.strictObject({
      provider: z.enum(renameSources), account_id: id, ad_group_id: id,
      campaign_id: id.optional().describe('Parent campaign ID (required by Microsoft).'),
      name: entityName(1000),
    }),
    contextTarget(ctx, input) {
      return { accountId: input.account_id, provider: renameProvider(registry, ctx.providers.get(input.provider), input.provider,
        adGroupMapping(input.provider).rename, input.account_id, input.ad_group_id, input.name, input.campaign_id) };
    },
  }));
  return tools;
}

/** OpenAI, Snapchat and Spotify do not name the campaign on an ad. Its ad groups are read to find the ads of one campaign. */
async function campaignAdGroups(registry: ToolRegistry, provider: 'openai' | 'snapchat' | 'spotify', accountId: string, campaignId: string,
  ctx: ToolContext): Promise<{ ids: string[]; truncated: boolean }> {
  const mapping = adGroupMapping(provider);
  const result = record.safeParse(await registry.call(mapping.list, adGroupRead(provider, accountId, 500, campaignId), ctx)).data;
  const data = rows.safeParse(mapping.collection ? result?.[mapping.collection] : result);
  if (!data.success) throw new AdportError('PROVIDER_ERROR', 'The provider returned an invalid ad-group list.');
  return { ids: data.data.map(row => entityId.parse(row[mapping.fields?.[0] ?? 'id'])), truncated: result?.truncated === true };
}

export function adTools(registry: ToolRegistry, sources: readonly AdEntityProvider[],
  writeSources: readonly AdEntityProvider[]): AnyToolDefinition[] {
  const tools: AnyToolDefinition[] = [];
  if (sources.length) tools.push(defineTool({
    name: 'ads_list', namespace: 'campaigns', sourceProviders: sources, catalog,
    description: 'List ad IDs, names, configured status and parent IDs for one provider and ad account. Set include_creatives=true to include creative copy, landing URLs and media preview URLs where supported. A truncated result may omit ads. Some providers require campaign_id or ad_group_id.',
    input: z.strictObject({
      provider: z.enum(sources),
      account_id: id,
      campaign_id: id.optional().describe('Filter to one campaign (required by providers that scope ads by campaign).'),
      ad_group_id: id.optional().describe('Filter to one ad group or ad set (required by providers that scope ads by ad group).'),
      include_creatives: z.boolean().default(false).describe('Include creative copy, landing URLs and media preview URLs when supported by the provider.'),
      limit: z.number().int().min(1).max(500).default(100),
    }),
    output: adsOutput,
    presentation: 'records',
    annotations: { readOnly: true, openWorld: true },
    async handler({ provider, account_id, campaign_id, ad_group_id, include_creatives, limit }, ctx) {
      ctx.providers.get(provider);
      const mapping = adMapping(provider);
      const useCreativeTool = Boolean(include_creatives && mapping.creativeTool);
      const targetToolName = useCreativeTool ? mapping.creativeTool! : mapping.list;
      const tool = registry.get(targetToolName);
      if (tool.namespace !== provider || !tool.annotations.readOnly) {
        throw new AdportError('INVALID_INPUT', 'Ad listing is unavailable on this provider connection.');
      }
      const collection = useCreativeTool ? 'creatives' : mapping.collection;
      const read = async (groupId?: string) => {
        const result = await registry.call(tool.name, adRead(provider, account_id, limit, campaign_id, groupId, include_creatives), ctx);
        const resultRecord = record.safeParse(result).data;
        const data = rows.safeParse(collection ? resultRecord?.[collection] : result);
        if (!data.success) throw new AdportError('PROVIDER_ERROR', 'The provider returned an invalid ad list.');
        // OpenAI does not name the ad group either, so it comes from the filter.
        const tagged = groupId && provider === 'openai' ? data.data.map(row => ({ ...row, ad_group_id: groupId })) : data.data;
        return { rows: tagged, creatives: resultRecord?.creatives, truncated: resultRecord?.truncated === true };
      };
      let pages: Awaited<ReturnType<typeof read>>[] = [], unread = false;
      if (campaign_id && (provider === 'openai' || provider === 'snapchat' || provider === 'spotify')) {
        const groups = await campaignAdGroups(registry, provider, account_id, campaign_id, ctx);
        const wanted = ad_group_id ? groups.ids.filter(value => value === ad_group_id) : groups.ids;
        if (ad_group_id && !wanted.length && groups.truncated) throw new AdportError('INVALID_INPUT', 'This campaign has too many ad groups to confirm the parent. List ads by ad_group_id without campaign_id.');
        let next = 0;
        while (next < wanted.length && pages.reduce((count, page) => count + page.rows.length, 0) <= limit) {
          pages.push(...await Promise.all(wanted.slice(next, next + 5).map(read)));
          next += 5;
        }
        unread = next < wanted.length || (!ad_group_id && groups.truncated);
      } else pages = [await read(ad_group_id)];
      const found = pages.flatMap(page => page.rows);
      const [idField, nameField, statusField, campaignField, adGroupField] = useCreativeTool
        ? (['id', 'name', 'status', 'campaign_id', 'ad_group_id'] as const)
        : (mapping.fields ?? ['id', 'name', 'status', 'campaign_id', 'ad_group_id']);
      let filtered = found;
      if (campaign_id && ['tiktok', 'gravity', 'x'].includes(provider)) {
        filtered = filtered.filter(row => {
          const cid = parseOptionalId(row[campaignField]);
          return cid === null || cid === campaign_id;
        });
      }
      const sliced = filtered.slice(0, limit);
      const ads = sliced.map(row => {
        if (provider === 'google' && !useCreativeTool) {
          const groupAd = record.safeParse(row.adGroupAd ?? row.ad_group_ad).data;
          const ad = record.safeParse(groupAd?.ad).data;
          const camp = record.safeParse(row.campaign).data;
          const group = record.safeParse(row.adGroup ?? row.ad_group).data;
          const parsed = entityId.safeParse(ad?.id);
          if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'The provider returned an ad without a valid ID.');
          return {
            id: parsed.data,
            name: typeof ad?.name === 'string' ? ad.name : null,
            status: typeof groupAd?.status === 'string' ? groupAd.status : null,
            campaign_id: parseOptionalId(camp?.id) ?? campaign_id ?? null,
            ad_group_id: parseOptionalId(group?.id) ?? ad_group_id ?? null,
          };
        }
        const parsed = entityId.safeParse(row[idField]);
        if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'The provider returned an ad without a valid ID.');
        const name = row[nameField], status = row[statusField];
        return {
          id: parsed.data,
          name: typeof name === 'string' ? name : null,
          status: typeof status === 'string' ? status : null,
          campaign_id: parseOptionalId(row[campaignField]) ?? campaign_id ?? null,
          ad_group_id: (adGroupField ? parseOptionalId(row[adGroupField]) : null) ?? ad_group_id ?? null,
        };
      });
      let creatives: Creative[] | undefined;
      if (include_creatives) {
        if (mapping.creativeCard) {
          const rawCreatives = z.array(creativeSchema).safeParse(pages.flatMap(page => page.creatives));
          if (!rawCreatives.success) throw new AdportError('PROVIDER_ERROR', 'The provider returned invalid creative details.');
          const keptIds = new Set(ads.map(entry => entry.id));
          creatives = rawCreatives.data.filter(entry => keptIds.has(entry.id)).slice(0, limit);
        } else {
          creatives = [];
        }
      }
      const providerTruncated = unread || pages.some(page => page.truncated);
      return {
        provider, account_id, ads,
        ...(creatives !== undefined ? { creatives } : {}),
        truncated: providerTruncated || filtered.length > limit,
      };
    },
  }));
  if (writeSources.length) tools.push(guardedWriteTool({
    name: 'ad_set_status', namespace: 'campaigns', sourceProviders: writeSources, catalog,
    description: 'Pause or activate one ad. Some providers require ad_group_id or campaign_id.',
    provider: 'campaigns', kind: 'update', openWorld: true,
    payload: z.strictObject({
      provider: z.enum(writeSources),
      account_id: id,
      ad_id: id,
      ad_group_id: id.optional().describe('Parent ad group ID (required by providers that scope ad updates by ad group).'),
      campaign_id: id.optional().describe('Parent campaign ID (required by providers that scope ad updates by campaign).'),
      status: z.enum(['paused', 'active']),
    }),
    contextTarget(ctx, input) {
      return { accountId: input.account_id, provider: adStatusProvider(registry, ctx.providers.get(input.provider), input.provider,
        input.account_id, input.ad_id, input.status, input.ad_group_id, input.campaign_id) };
    },
  }));
  return tools;
}
