import { writePlanFor } from '../provider.js';
import { z } from 'zod';
import { planCopy, type CopyLevel, type CopyRequest } from '../copies.js';
import { AdportError } from '../errors.js';
import type { AdProvider } from '../provider.js';
import { entityName } from '../rename.js';
import { nativeDelegatedProvider } from './campaigns.js';
import type { ToolProvider } from './catalog.js';
import type { AnyToolDefinition, ToolRegistry } from './registry.js';
import { guardedWriteTool } from './write.js';

const CAMPAIGNS = ['apple', 'ebay', 'google', 'gravity', 'linkedin', 'meta', 'microsoft', 'openai', 'pinterest', 'reddit', 'snapchat', 'spotify', 'tiktok', 'x'] as const satisfies readonly ToolProvider[];
export type CopyProvider = typeof CAMPAIGNS[number];
/** Platforms on which Adport can copy each level. LinkedIn has no level between campaign and ad, and eBay ads are listings. */
export const COPY_PROVIDERS: Record<CopyLevel, readonly CopyProvider[]> = {
  campaign: CAMPAIGNS,
  ad_group: CAMPAIGNS.filter(id => id !== 'ebay' && id !== 'linkedin'),
  ad: CAMPAIGNS.filter(id => id !== 'ebay'),
};

const id = z.string().min(1).max(200), when = z.iso.datetime({ offset: true });
const copyName = entityName(1000), include = z.enum(['nothing', 'ad_groups', 'ads']).default('ads').describe('What inside is copied too');
const dates = { start_time: when.optional().describe('New start. A start in the past is moved to now when omitted'), end_time: when.nullable().optional().describe('New end, null for none. Kept when omitted') };
const PAYLOADS = {
  campaign: { campaign_id: id, name: copyName, include, ...dates },
  ad_group: {
    ad_group_id: id, campaign_id: id.optional().describe('Its campaign. Required by Microsoft'), to_campaign_id: id.optional().describe('Copies into another campaign of the account'),
    name: copyName.optional(), include: z.enum(['nothing', 'ads']).default('ads').describe('What inside is copied too'), ...dates,
  },
  ad: {
    ad_id: id, ad_group_id: id.optional().describe('Its ad group. Required by Google, Gravity, Microsoft and X'), campaign_id: id.optional().describe('Its campaign. Required by Microsoft'),
    to_ad_group_id: id.optional().describe('Copies into another ad group of the account'), to_campaign_id: id.optional().describe('Campaign of to_ad_group_id for Microsoft. On LinkedIn, the campaign for the copy'),
    name: copyName.optional(), ...dates,
  },
};
const DESCRIPTIONS = {
  campaign: 'Copy a campaign with its ad groups and ads, up to 50 objects, for example to test a change. The copy is paused. What is inside keeps its on or off setting, budgets, targeting and creatives.',
  ad_group: 'Copy an ad group, ad set, ad squad or line item with its ads, in the same campaign or into another one. The copy is paused.',
  ad: 'Copy an ad with its creative, in the same ad group or into another one. The copy is paused.',
};

/** Meta copies through its own tools, which know its copy endpoints. */
function metaCopy(registry: ToolRegistry, provider: AdProvider, level: CopyLevel, accountId: string, input: CopyRequest): AdProvider {
  const tool = { campaign: 'meta_duplicate_campaign', ad_group: 'meta_duplicate_ad_set', ad: 'meta_duplicate_ad' }[level], given = level === 'ad' ? undefined : input.include;
  if (level === 'ad' && (input.start_time !== undefined || input.end_time !== undefined)) throw new AdportError('INVALID_INPUT', 'Meta keeps the dates on the ad set, so start_time and end_time do not apply to an ad.');
  if (level === 'ad' && input.to_campaign_id && !input.to_ad_group_id) throw new AdportError('INVALID_INPUT', 'Name the ad set for the copy with to_ad_group_id.');
  const parsed = registry.get(tool).input.safeParse({
    account_id: accountId, name: input.name, start_time: input.start_time, end_time: input.end_time,
    ...(level === 'campaign' ? { campaign_id: input.campaign_id, include: given === 'nothing' ? 'campaign' : given === 'ad_groups' ? 'ad_sets' : 'ads' }
      : level === 'ad_group' ? { ad_set_id: input.ad_group_id, campaign_id: input.to_campaign_id, include: given === 'nothing' ? 'ad_set' : 'ads' }
      : { ad_id: input.ad_id, ad_set_id: input.to_ad_group_id }),
  });
  if (!parsed.success) throw new AdportError('INVALID_INPUT', `This copy is not valid on Meta. ${parsed.error.issues[0]?.message ?? ''}`.trim());
  const { account_id: _account, pending_operation_id: _pending, ...payload } = parsed.data;
  return nativeDelegatedProvider(provider, tool, Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined)));
}

export function copyTools(registry: ToolRegistry, sources: Record<CopyLevel, readonly CopyProvider[]>): AnyToolDefinition[] {
  return (['campaign', 'ad_group', 'ad'] as const).filter(level => sources[level].length).map(level => guardedWriteTool({
    name: `${level}_duplicate`, namespace: 'campaigns', sourceProviders: sources[level], catalog: { category: 'campaigns', exposure: 'standard' },
    description: DESCRIPTIONS[level], provider: 'campaigns', kind: 'create', destructive: false, openWorld: true,
    payload: z.strictObject({ provider: z.enum(sources[level]), account_id: id, ...PAYLOADS[level] } as z.ZodRawShape),
    contextTarget(ctx, raw) {
      const { provider: source, account_id: accountId, ...input } = raw as unknown as CopyRequest & { provider: CopyProvider; account_id: string }, native = ctx.providers.get(source);
      if (source === 'meta') return { accountId, provider: metaCopy(registry, native, level, accountId, input) };
      const target = native.copies?.(accountId);
      if (!target) throw new AdportError('INVALID_INPUT', `Copying is not available on this ${source} connection.`);
      return { accountId, provider: {
        id: native.id, capabilities: () => native.capabilities(), listAccounts: () => native.listAccounts(), report: query => native.report(query),
        ...(native.accountMetadata ? { accountMetadata: (account: string) => native.accountMetadata!(account) } : {}),
        previewWrite: async (op, guard) => { const { execute: _execute, ...preview } = await writePlanFor(guard, () => planCopy(target, level, op)); return preview; },
        applyWrite: async (op, guard) => (await writePlanFor(guard, () => planCopy(target, level, op))).execute(),
      } };
    },
  }));
}
