import { z } from 'zod';
import { canonicalAccountId } from '../account-id.js';
import { AdportError, type AdportErrorCode } from '../errors.js';
import type { ChangeSet, ChangeSetItem } from '../policy/change-set.js';
import { budgetKind, type Account, type AdProvider, type PreviewItem, type WriteOperation } from '../provider.js';
import {
  adGroupStatusProvider,
  adStatusProvider,
  nativeAdGroupBudgetProvider,
  nativeBudgetProvider,
  nativeStatusProvider,
} from './campaigns.js';
import type { AdEntityProvider, AdGroupProvider, CampaignProvider } from './campaign-mappings.js';
import type { AnyToolDefinition, ToolContext, ToolRegistry } from './registry.js';
import { reviewWrite, type ReviewField } from './review.js';
import { guardedWriteTool } from './write.js';

export const MAX_BULK_CHANGES = 100;

export interface BulkSources {
  campaignStatus: readonly CampaignProvider[];
  campaignBudget: readonly CampaignProvider[];
  adGroupStatus: readonly AdGroupProvider[];
  adGroupBudget: readonly AdGroupProvider[];
  adStatus: readonly AdEntityProvider[];
}
type BulkProvider = CampaignProvider | AdGroupProvider | AdEntityProvider;

const id = z.string().min(1).max(200);
const amount = z.number().positive().finite().optional();
const changeFor = (providers: readonly BulkProvider[]) => z.strictObject({
  provider: z.enum(providers),
  account_id: id,
  level: z.enum(['campaign', 'ad_group', 'ad']).describe('ad_group also means ad set, ad squad or line item.'),
  id: id.describe('Native ID of the campaign, ad group or ad.'),
  campaign_id: id.optional().describe('Parent campaign; required for Microsoft ad groups and ads.'),
  ad_group_id: id.optional().describe('Parent ad group; required for Google and Microsoft ads.'),
  status: z.enum(['paused', 'active']).optional(),
  daily_budget: amount.describe('Whole account currency units.'),
  total_budget: amount.describe('Lifetime budget in whole account currency units.'),
});
const payloadFor = (providers: readonly BulkProvider[]) => z.object({
  changes: z.array(changeFor(providers)).min(1).max(MAX_BULK_CHANGES)
    .describe('Each change sets exactly one of status, daily_budget or total_budget.'),
});
type Change = z.infer<ReturnType<typeof changeFor>>;
type Setting = 'status' | 'daily_budget' | 'total_budget';

const LEVELS = { campaign: ['campaign', 'campaigns'], ad_group: ['ad group', 'ad groups'], ad: ['ad', 'ads'] } as const;
const plural = (count: number, [one, many]: readonly [string, string]) => `${count} ${count === 1 ? one : many}`;
const settingsOf = (change: Change) => (['status', 'daily_budget', 'total_budget'] as const).filter(key => change[key] !== undefined);
const only = <T>(values: readonly T[]) => new Set(values).size === 1 ? values[0] : undefined;

/** Some platforms keep one amount and its existing schedule. A daily amount must never replace a lifetime budget unnoticed in a long list. */
function sameSchedule(native: AdProvider, setting: 'daily_budget' | 'total_budget'): AdProvider {
  const other = setting === 'daily_budget' ? 'total' : 'daily';
  return { ...native, previewWrite: async (op, guard) => {
    const preview = await native.previewWrite(op, guard);
    if (preview.budgetDeltas.some(delta => budgetKind(delta) === other)) {
      throw new AdportError('INVALID_INPUT', other === 'total' ? 'This is a lifetime budget. Set total_budget instead of daily_budget.' : 'This is a daily budget. Set daily_budget instead of total_budget.');
    }
    return preview;
  } };
}

/** Translate one shared change into the same native operation its single-change tool would run. */
function resolve(registry: ToolRegistry, provider: AdProvider, sources: BulkSources, change: Change, setting: Setting, accounts: () => Promise<Account[]>): ChangeSetItem {
  const { provider: source, account_id, level } = change;
  const operation = (tool: string, payload: Record<string, unknown>, native: AdProvider): ChangeSetItem => ({
    provider: native, target: `${LEVELS[level][0]} ${change.id}`,
    op: { tool, provider: source, accountId: account_id, kind: 'update', payload } satisfies WriteOperation,
  });
  const supports = <T extends string>(list: readonly T[]): T => {
    const match = list.find(value => value === source);
    if (!match) throw new AdportError('INVALID_INPUT', `This change is not available for ${LEVELS[level][1]} on ${source}.`);
    return match;
  };
  if (setting === 'status') {
    const status = change.status!;
    if (level === 'campaign') return operation('campaign_set_status', { provider: source, campaign_id: change.id, status },
      nativeStatusProvider(registry, provider, supports(sources.campaignStatus), account_id, change.id, status));
    if (level === 'ad_group') return operation('ad_group_set_status', { provider: source, ad_group_id: change.id, ...(change.campaign_id ? { campaign_id: change.campaign_id } : {}), status },
      adGroupStatusProvider(registry, provider, supports(sources.adGroupStatus), account_id, change.id, status, change.campaign_id));
    return operation('ad_set_status', { provider: source, ad_id: change.id, ...(change.ad_group_id ? { ad_group_id: change.ad_group_id } : {}), ...(change.campaign_id ? { campaign_id: change.campaign_id } : {}), status },
      adStatusProvider(registry, provider, supports(sources.adStatus), account_id, change.id, status, change.ad_group_id, change.campaign_id));
  }
  const budget = { [setting]: change[setting]! };
  if (level === 'campaign') return operation('campaign_set_budget', { provider: source, campaign_id: change.id, ...budget },
    sameSchedule(nativeBudgetProvider(registry, provider, supports(sources.campaignBudget), account_id, change.id, budget, accounts), setting));
  if (level === 'ad_group') return operation('ad_group_set_budget', { provider: source, ad_group_id: change.id, ...budget },
    sameSchedule(nativeAdGroupBudgetProvider(registry, provider, supports(sources.adGroupBudget), account_id, change.id, budget, accounts), setting));
  throw new AdportError('INVALID_INPUT', 'Ads have no budget of their own. Set the budget of the campaign or ad group.');
}

async function changeSet(registry: ToolRegistry, tool: AnyToolDefinition, sources: BulkSources, ctx: ToolContext, changes: Change[]): Promise<ChangeSet> {
  const readers = new Map<string, () => Promise<Account[]>>();
  // Account names and currencies are the same for every change; read them once.
  const accountsOf = (provider: AdProvider) => {
    let reader = readers.get(provider.id);
    if (!reader) {
      let accounts: Promise<Account[]> | undefined;
      reader = () => accounts ??= provider.listAccounts();
      readers.set(provider.id, reader);
    }
    return reader;
  };
  const problems: Array<{ change: number; target: string; reason: string }> = [], codes = new Set<AdportErrorCode>();
  const seen = new Map<string, number>();
  const items: ChangeSetItem[] = [], settings: Setting[] = [];
  for (const [index, change] of changes.entries()) {
    const report = (reason: string) => problems.push({ change: index + 1, target: `${LEVELS[change.level][0]} ${change.id}`, reason });
    const [setting, ...more] = settingsOf(change);
    if (!setting || more.length) { report('Set exactly one of status, daily_budget or total_budget.'); continue; }
    const key = [change.provider, canonicalAccountId(change.provider, change.account_id), change.level, change.id, setting].join(':');
    const first = seen.get(key);
    if (first !== undefined) { report(`Repeats change ${first}.`); continue; }
    seen.set(key, index + 1);
    try {
      const provider = ctx.providers.get(change.provider);
      // The set has no single account, so access is checked for every change.
      await ctx.authorizeToolCall?.(tool, { provider: change.provider, account_id: change.account_id });
      items.push(resolve(registry, provider, sources, change, setting, accountsOf(provider)));
      settings.push(setting);
    } catch (error) {
      if (!(error instanceof AdportError)) throw error;
      codes.add(error.code);
      report(error.code === 'NOT_CONNECTED' ? `${change.provider} is not available in this connection.` : error.message);
    }
  }
  if (problems.length) {
    const code = (['POLICY_VIOLATION', 'NOT_CONNECTED'] as const).find(value => codes.has(value)) ?? 'INVALID_INPUT';
    throw new AdportError(code, `${problems.length} of ${changes.length} changes need a correction, so nothing was previewed. `
      + problems.slice(0, 10).map(item => `Change ${item.change} (${item.target}): ${item.reason}`).join(' ')
      + (problems.length > 10 ? ` ${problems.length - 10} more are listed in details.` : ''), { problems });
  }
  return { items, async compose(previews) {
    const currencies = new Map<string, string>();
    for (const provider of new Set(items.filter((_, index) => settings[index] !== 'status').map(item => item.op.provider))) {
      // A missing currency only hides the total. It never changes an amount.
      const accounts = await accountsOf(ctx.providers.get(provider))().catch(() => []);
      for (const account of accounts) if (account.currency) currencies.set(`${provider}:${canonicalAccountId(provider, account.id)}`, account.currency);
    }
    const currencyOf = (op: WriteOperation) => currencies.get(`${op.provider}:${canonicalAccountId(op.provider, op.accountId)}`);
    const totals = new Map<string, { before: number; after: number }>();
    let untotalled = 0;
    const listed = items.map((item, index): PreviewItem => {
      const preview = previews[index]!, review = reviewWrite(item.op, preview), currency = currencyOf(item.op);
      if (settings[index] === 'daily_budget') for (const delta of preview.budgetDeltas) {
        const unit = delta.currency ?? currency;
        if (!unit || delta.fromMicros === undefined) { untotalled++; continue; }
        const total = totals.get(unit) ?? { before: 0, after: 0 };
        totals.set(unit, { before: total.before + delta.fromMicros, after: total.after + delta.toMicros });
      }
      return {
        provider: item.op.provider, accountId: item.op.accountId, subject: review.subject ?? item.target,
        fields: review.fields.filter(field => !/\bid$/i.test(field.label)).map(field => field.format !== 'money' ? field : {
          ...field, label: settings[index] === 'total_budget' ? 'Total budget' : 'Daily budget',
          ...(field.currency ?? currency ? { currency: field.currency ?? currency } : {}),
        }),
        ...(review.notices.length ? { notices: review.notices } : {}),
      };
    });
    const count = (match: (change: Change) => boolean) => changes.filter(match).length;
    const actions = (Object.keys(LEVELS) as Array<Change['level']>).flatMap(level => {
      const paused = count(change => change.level === level && change.status === 'paused');
      const activated = count(change => change.level === level && change.status === 'active');
      return [...(paused ? [`pause ${plural(paused, LEVELS[level])}`] : []), ...(activated ? [`activate ${plural(activated, LEVELS[level])}`] : [])];
    });
    const daily = count(change => change.daily_budget !== undefined), total = count(change => change.total_budget !== undefined);
    if (daily) actions.push(`set ${plural(daily, ['daily budget', 'daily budgets'])}`);
    if (total) actions.push(`set ${plural(total, ['total budget', 'total budgets'])}`);
    const accounts = new Set(items.map(item => `${item.op.provider}:${canonicalAccountId(item.op.provider, item.op.accountId)}`)).size;
    const text = actions.join(', '), summary = `${text.charAt(0).toUpperCase()}${text.slice(1)} in ${plural(accounts, ['account', 'accounts'])}`;
    const activated = count(change => change.status === 'active');
    const notices = [
      ...(activated ? [`${plural(activated, ['item', 'items'])} will be able to spend after this is applied.`] : []),
      ...(untotalled ? [`${plural(untotalled, ['budget is', 'budgets are'])} missing from the totals because the current value or currency is unknown.`] : []),
    ];
    const fields: ReviewField[] = [
      { label: 'Changes', after: items.length },
      ...[...totals].map(([currency, value]): ReviewField => ({ label: 'Daily budgets in total', format: 'money', currency, ...value })),
    ];
    return {
      summary, changes: actions.map(action => `~ ${action}`), items: listed,
      review: {
        provider: only(items.map(item => item.op.provider)) ?? 'multiple', accountId: scopeOf(changes).accountId, kind: 'update',
        title: `Apply ${plural(items.length, ['change', 'changes'])}`, subject: summary, fields, notices,
      },
    };
  } };
}

/** A set spanning platforms or accounts has no single owner; each change names its own. */
function scopeOf(changes: readonly Change[]) {
  return {
    provider: only(changes.map(change => change.provider)) ?? 'multiple',
    accountId: only(changes.map(change => change.account_id)) ?? 'multiple',
  };
}

export function bulkTools(registry: ToolRegistry, sources: BulkSources): AnyToolDefinition[] {
  const providers = [...new Set<BulkProvider>([...sources.campaignStatus, ...sources.campaignBudget, ...sources.adGroupStatus, ...sources.adGroupBudget, ...sources.adStatus])].sort();
  if (!providers.length) return [];
  return [guardedWriteTool({
    name: 'campaigns_bulk_update', namespace: 'campaigns', sourceProviders: providers,
    catalog: { category: 'campaigns', exposure: 'standard' },
    description: `Pause, activate or set budgets for up to ${MAX_BULK_CHANGES} campaigns, ad groups or ads at once, across accounts and platforms, with one preview and one approval. Use it instead of repeating single changes. If any change is invalid or breaks a policy, all problems are returned and nothing can be applied. On apply, each change reports its own result; read failed ones again before retrying them.`,
    provider: 'campaigns', kind: 'update', openWorld: true,
    payload: payloadFor(providers),
    payloadForProviders: selected => payloadFor(providers.filter(provider => selected.some(value => value === provider))),
    contextTarget(_ctx, input) {
      const { provider, accountId } = scopeOf(input.changes);
      return { accountId, provider: { id: provider } as AdProvider };
    },
    changeSet: (ctx, input) => changeSet(registry, registry.get('campaigns_bulk_update'), sources, ctx, input.changes),
  })];
}
