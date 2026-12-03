import { z } from 'zod';
import { AdportError } from '../errors.js';
import type { AdProvider, WriteOperation } from '../provider.js';
import { campaignMapping, type CampaignProvider } from './campaign-mappings.js';
import { defineTool, type ToolRegistry, type AnyToolDefinition } from './registry.js';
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
const record = z.record(z.string(), z.unknown());
const rows = z.array(record);
const campaignId = z.union([id, z.number().int().nonnegative().safe()]).transform(value => String(value));
const defaultFields = ['id', 'name', 'status'] as const;
const catalog = { category: 'campaigns', exposure: 'standard' } as const;

function campaignRead(provider: CampaignProvider, accountId: string, limit: number) {
  if (provider === 'google') return {
    customer_id: accountId,
    resource: 'campaign',
    fields: ['campaign.id', 'campaign.name', 'campaign.status'],
    order_by: ['campaign.id ASC'],
    limit: limit + 1,
  };
  return { account_id: accountId, ...(provider === 'apple' || provider === 'meta' || provider === 'unity' ? { limit: limit + 1 } : {}) };
}

function nativeDelegatedProvider(provider: AdProvider, toolName: string, payload: Record<string, unknown>,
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

// Meta budgets use the currency's minimum unit. These currencies have offset 1,
// so "whole units x 100" would set a budget 100x too high.
const META_OFFSET_ONE_CURRENCIES = new Set(['CLP', 'COP', 'CRC', 'HUF', 'IDR', 'ISK', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);

async function assertCentCurrency(provider: AdProvider, accountId: string): Promise<void> {
  const normalized = accountId.replace(/^act_/, '');
  const account = (await provider.listAccounts()).find(entry => entry.id.replace(/^act_/, '') === normalized);
  const currency = account?.currency?.toUpperCase();
  let decimals: number | undefined;
  try {
    decimals = currency ? new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits : undefined;
  } catch { decimals = undefined; }
  if (!currency || decimals !== 2 || META_OFFSET_ONE_CURRENCIES.has(currency)) {
    throw new AdportError('INVALID_INPUT', `campaign_set_budget cannot convert Meta budgets for account ${accountId}`
      + (currency ? ` (currency ${currency})` : ' (currency unknown)')
      + '. Use meta_set_budget with daily_budget_cents in the currency\'s minimum unit.');
  }
}

function nativeStatusProvider(registry: ToolRegistry, provider: AdProvider, source: CampaignProvider,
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

function convertBudgetAmount(amount: number, unit: 'whole' | 'cents' | 'micros', source: CampaignProvider,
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

function nativeBudgetProvider(registry: ToolRegistry, provider: AdProvider, source: CampaignProvider,
  accountId: string, campaignId: string, input: { daily_budget?: number; total_budget?: number }): AdProvider {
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
  if (hasTotal && !extra) {
    throw new AdportError('INVALID_INPUT', source === 'meta'
      ? 'Use meta_set_lifetime_budget to update Meta lifetime campaign budgets.'
      : `Total/lifetime campaign budgets are unavailable via campaign_set_budget for ${source}; provide daily_budget instead.`);
  }
  const amount = hasTotal ? input.total_budget! : input.daily_budget!;
  const fieldName = hasTotal ? 'total_budget' : 'daily_budget';
  const toolName = source + '_set_budget';
  const definition = registry.get(toolName);
  const converted = convertBudgetAmount(amount, budget.unit, source, fieldName);
  const nativeInput = definition.input.safeParse({
    account_id: accountId,
    [budget.idField]: campaignId,
    [budget.amountField]: converted,
    ...extra,
  });
  if (!nativeInput.success || nativeInput.data.account_id !== accountId || definition.namespace !== source || definition.annotations.readOnly !== false) {
    const reason = nativeInput.success ? '' : ` ${nativeInput.error.issues[0]?.message ?? ''}`;
    throw new AdportError('INVALID_INPUT', `Invalid campaign budget input for ${source}.${reason}`);
  }
  const { account_id: _accountId, pending_operation_id: _pending, ...payload } = nativeInput.data;
  return nativeDelegatedProvider(provider, toolName, payload,
    budget.unit === 'cents' ? () => assertCentCurrency(provider, accountId) : undefined);
}

export function campaignTools(registry: ToolRegistry, sources: readonly CampaignProvider[],
  writeSources: readonly CampaignProvider[],
  budgetSources: readonly CampaignProvider[] = writeSources.filter(id => Boolean(campaignMapping(id).budget))): AnyToolDefinition[] {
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
      const data = rows.safeParse(mapping.collection ? record.safeParse(result).data?.[mapping.collection] : result);
      if (!data.success) throw new AdportError('PROVIDER_ERROR', 'The provider returned an invalid campaign list.');
      const [idField, nameField, statusField] = mapping.fields ?? defaultFields;
      const campaigns = data.data.slice(0, limit).map(row => {
        const entry = provider === 'google' ? record.safeParse(row.campaign).data : row;
        const parsed = campaignId.safeParse(entry?.[idField]);
        if (!parsed.success) throw new AdportError('PROVIDER_ERROR', 'The provider returned a campaign without a valid ID.');
        const name = entry?.[nameField], status = entry?.[statusField];
        return { id: parsed.data, name: typeof name === 'string' ? name : null, status: typeof status === 'string' ? status : null };
      });
      return {
        provider, account_id, campaigns,
        // TikTok's native list returns only the first 100 campaigns.
        truncated: data.data.length > limit || (provider === 'tiktok' && data.data.length >= 100),
      };
    },
  })];
  if (writeSources.length) tools.push(guardedWriteTool({
    name: 'campaign_set_status', namespace: 'campaigns', sourceProviders: writeSources, catalog,
    description: 'Pause or activate one campaign. For LinkedIn activation, use linkedin_set_campaign_status with advertiser consent.',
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
    description: 'Update a campaign’s daily budget (or total_budget on Gravity, LinkedIn, OpenAI, Reddit, Snapchat, X) in whole account currency units. For Meta ad-set or lifetime budgets and Spotify ad-set budgets, use the provider tool.',
    provider: 'campaigns', kind: 'update', openWorld: true,
    payload: z.strictObject({
      provider: z.enum(budgetSources),
      account_id: id,
      campaign_id: id,
      daily_budget: z.number().positive().finite().optional().describe('Daily budget in whole account currency units (e.g. 50 for 50.00). Provide either daily_budget or total_budget.'),
      total_budget: z.number().positive().finite().optional().describe('Total/lifetime budget in whole account currency units (Gravity, LinkedIn, OpenAI, Reddit, Snapchat, X). Provide either daily_budget or total_budget.'),
    }),
    contextTarget(ctx, input) {
      return { accountId: input.account_id, provider: nativeBudgetProvider(registry, ctx.providers.get(input.provider),
        input.provider, input.account_id, input.campaign_id, input) };
    },
  }));
  return tools;
}
