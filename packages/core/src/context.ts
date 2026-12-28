import { z } from 'zod';
import { AdportError } from './errors.js';
import { analyticsTools } from './tools/acquisition.js';
import {
  AD_GROUP_PROVIDERS,
  AD_PROVIDERS,
  CAMPAIGN_PROVIDERS,
  adGroupMapping,
  adMapping,
  campaignMapping,
  type AdEntityProvider,
  type AdGroupProvider,
  type CampaignProvider,
} from './tools/campaign-mappings.js';
import { bulkTools } from './tools/bulk.js';
import { adGroupTools, adTools, campaignTools } from './tools/campaigns.js';
import { COPY_PROVIDERS, copyTools, type CopyProvider } from './tools/copies.js';
import { CUSTOMER_LIST_PROVIDERS, customerListTools, type CustomerListProvider } from './tools/customer-lists.js';
import { auditTools } from './audit/tools.js';
import { CredentialStore } from './credentials/store.js';
import { PolicyEngine } from './policy/engine.js';
import { loadPolicy } from './policy/policy.js';
import { ProviderRegistry, type AdProvider } from './provider.js';
import { builtinTools } from './tools/builtin.js';
import { ToolRegistry, type AnyToolDefinition, type ToolContext } from './tools/registry.js';
import type { FindingsRepository } from './audit/store.js';
import { mediaTools } from './tools/media.js';
import { briefTools } from './tools/brief.js';
import type { BriefService } from './brief.js';
import { monitoringTools } from './tools/monitoring.js';
import type { MonitoringService } from './monitoring.js';
import type { MediaLibrary } from './media.js';
import { ANALYTICS_PROVIDERS, toolInSelection, type ToolProvider, type ToolSelection } from './tools/catalog.js';
import { capabilityTools } from './tools/capabilities.js';
import type { ToolCatalogContext } from './tools/registry.js';

export interface ProviderModule {
  provider: AdProvider;
  tools: AnyToolDefinition[];
}

export interface CreateContextOptions {
  policyPath?: string;
  /** Extra providers with their tools (e.g. the Google provider from @adport/provider-google). */
  providerModules?: ProviderModule[];
  /** Platforms this host can connect, including those with no credentials yet. */
  capabilityProviders?: readonly ToolProvider[];
  /** A hosted multi-project catalog may describe available website platforms before connection. */
  analyticsProviders?: readonly typeof ANALYTICS_PROVIDERS[number][];
  /** Hosted catalogs can advertise providers which a different selected project may have connected. */
  campaignProviders?: readonly CampaignProvider[];
  /** Hosted catalogs can advertise ad-group providers before a specific project connects them. */
  adGroupProviders?: readonly AdGroupProvider[];
  /** Hosted catalogs can advertise ad providers before a specific project connects them. */
  adProviders?: readonly AdEntityProvider[];
  /** Hosted catalogs can advertise customer lists before a specific project connects their platform. */
  customerListProviders?: readonly CustomerListProvider[];
  /** Declares the shared copy tools for these providers, also while they are not connected. */
  copyProviders?: readonly CopyProvider[];
  /** Hosted runtimes inject a tenant-scoped engine with durable database stores. */
  engine?: PolicyEngine;
  /** Optional hosted authorization boundary executed before every tool handler. */
  authorizeToolCall?: ToolContext['authorizeToolCall'];
  /** Hosted runtimes inject tenant-scoped finding persistence. */
  findings?: FindingsRepository;
  /** Advertise hosted project media tools. Defaults to true when `media` is supplied. */
  mediaTools?: boolean;
  media?: MediaLibrary;
  /** Advertise alert and schedule tools. Only hosts with a scheduler set this. */
  monitoringTools?: boolean;
  monitoring?: MonitoringService;
  /** Advertise the project brief. Only hosts that store projects set this. */
  briefTools?: boolean;
  brief?: BriefService;
}

export interface AdportRuntime {
  /** Set only by an isolated, server-provisioned reviewer runtime. */
  dataSource?: 'synthetic';
  ctx: ToolContext;
  registry: ToolRegistry;
  policySource: string;
}

function toolForSelection(tool: AnyToolDefinition, selection: ToolSelection): AnyToolDefinition {
  if (selection.profile === 'standard' && tool.standard) {
    tool = { ...tool, ...tool.standard, hosted: tool.standard };
  }
  if (!tool.sourceProviders || !selection.providers) return tool;
  const sources = tool.sourceProviders.filter(id => selection.providers!.includes(id));
  return { ...tool, sourceProviders: sources, input: tool.inputForProviders?.(sources) ?? tool.input.safeExtend({ provider: z.enum(sources) }) };
}

/** Filter execution as well as discovery; shared reads also see only selected providers. */
export function selectRuntimeCatalog(runtime: AdportRuntime, selection: ToolSelection, includeRawTools = false,
  discovery: Pick<ToolCatalogContext, 'canWrite' | 'manageAccessUrl' | 'excludedTools'> = {}): AdportRuntime {
  const registry = new ToolRegistry();
  registry.register(runtime.registry.list().filter(tool => toolInSelection(tool, selection, includeRawTools)).map(tool => toolForSelection(tool, selection)));
  // Keep transport instrumentation and the owning registry's validation path.
  registry.call = async (name, input, ctx) => {
    const tool = registry.get(name);
    if (tool.sourceProviders && input && typeof input === 'object' && 'provider' in input && !tool.sourceProviders.some(id => id === input.provider)) {
      throw new AdportError('NOT_CONNECTED', 'This platform is unavailable in the selected connection.');
    }
    if (selection.profile === 'standard' && tool.standard) {
      const parsed = tool.input.safeParse(input ?? {});
      if (!parsed.success) throw new AdportError('INVALID_INPUT', `Invalid input for ${name}`, parsed.error.issues);
      return runtime.registry.call(name, parsed.data, ctx);
    }
    return runtime.registry.call(name, input, ctx);
  };
  const providers = new ProviderRegistry();
  for (const provider of runtime.ctx.providers.list()) {
    if (selection.providers === null || selection.providers.some(id => id === provider.id)) providers.register(provider);
  }
  return { ...runtime, registry, ctx: { ...runtime.ctx, providers, registry,
    catalog: { ...(runtime.ctx.catalog ?? { tools: runtime.registry.list(), selection,
      connectedProviders: runtime.ctx.providers.list().map(provider => provider.id) }), ...discovery,
      includeRawTools: includeRawTools && (runtime.ctx.catalog?.includeRawTools ?? true),
      canWrite: runtime.ctx.catalog?.canWrite === false ? false : discovery.canWrite ?? runtime.ctx.catalog?.canWrite },
    authorizeToolCall: (tool, input) => runtime.ctx.authorizeToolCall?.(tool, input),
  } };
}

export function createToolRegistry(options: Pick<CreateContextOptions, 'providerModules' | 'analyticsProviders' | 'campaignProviders' | 'adGroupProviders' | 'adProviders' | 'customerListProviders' | 'copyProviders' | 'capabilityProviders' | 'mediaTools' | 'media' | 'monitoringTools' | 'briefTools'> = {}): ToolRegistry {
  const modules = options.providerModules ?? [];
  const registry = new ToolRegistry();
  registry.register(builtinTools());
  registry.register(capabilityTools(options.capabilityProviders));
  if (options.mediaTools ?? Boolean(options.media)) registry.register(mediaTools());
  registry.register(auditTools());
  if (options.monitoringTools) registry.register(monitoringTools());
  if (options.briefTools) registry.register(briefTools());

  for (const module of modules) {
    registry.register(module.tools);
  }
  const sources = options.analyticsProviders ?? ANALYTICS_PROVIDERS.filter(id => modules.some(m => m.provider.id === id && m.provider.acquisitionAnalytics));
  registry.register(analyticsTools(sources));
  const campaignSources = options.campaignProviders ?? CAMPAIGN_PROVIDERS.filter(id => modules.some(module =>
    module.provider.id === id && module.tools.some(tool => tool.name === campaignMapping(id).list)));
  const writableCampaignSources = campaignSources.filter(id => {
    const module = modules.find(entry => entry.provider.id === id);
    return !module || module.tools.some(tool => tool.name === id + '_set_campaign_status' && tool.annotations.readOnly === false);
  });
  const budgetCampaignSources = campaignSources.filter(id => {
    if (!campaignMapping(id).budget) return false;
    const module = modules.find(entry => entry.provider.id === id);
    return !module || module.tools.some(tool => tool.name === id + '_set_budget' && tool.annotations.readOnly === false);
  });
  const renamed = <T extends string>(ids: readonly T[], tool: (id: T) => string) => ids.filter(id => {
    const module = modules.find(entry => entry.provider.id === id);
    return !module || module.tools.some(entry => entry.name === tool(id) && entry.annotations.readOnly === false);
  });
  registry.register(campaignTools(registry, campaignSources, writableCampaignSources, budgetCampaignSources,
    renamed(campaignSources, id => campaignMapping(id).rename.tool)));
  const adGroupSources = options.adGroupProviders ?? AD_GROUP_PROVIDERS.filter(id => modules.some(module =>
    module.provider.id === id && module.tools.some(tool => tool.name === adGroupMapping(id).list)));
  const writableAdGroupSources = adGroupSources.filter(id => {
    const statusTool = adGroupMapping(id).statusTool;
    if (!statusTool) return false;
    const module = modules.find(entry => entry.provider.id === id);
    return !module || module.tools.some(tool => tool.name === statusTool && tool.annotations.readOnly === false);
  });
  const budgetAdGroupSources = adGroupSources.filter(id => {
    const budget = adGroupMapping(id).budget;
    if (!budget) return false;
    const module = modules.find(entry => entry.provider.id === id);
    return !module || module.tools.some(tool => tool.name === budget.tool && tool.annotations.readOnly === false);
  });
  registry.register(adGroupTools(registry, adGroupSources, writableAdGroupSources, budgetAdGroupSources,
    renamed(adGroupSources, id => adGroupMapping(id).rename.tool)));
  const adSources = options.adProviders ?? AD_PROVIDERS.filter(id => modules.some(module =>
    module.provider.id === id && module.tools.some(tool => tool.name === adMapping(id).list)));
  const writableAdSources = adSources.filter(id => {
    const statusTool = adMapping(id).statusTool;
    if (!statusTool) return false;
    const module = modules.find(entry => entry.provider.id === id);
    return !module || module.tools.some(tool => tool.name === statusTool && tool.annotations.readOnly === false);
  });
  registry.register(adTools(registry, adSources, writableAdSources));
  registry.register(bulkTools(registry, { campaignStatus: writableCampaignSources, campaignBudget: budgetCampaignSources, adGroupStatus: writableAdGroupSources, adGroupBudget: budgetAdGroupSources, adStatus: writableAdSources }));
  const copying = (sources: readonly CopyProvider[]) => sources.filter(id => options.copyProviders?.includes(id) ?? modules.some(module => module.provider.id === id && (module.provider.copies || module.tools.some(tool => tool.name === 'meta_duplicate_campaign'))));
  registry.register(copyTools(registry, { campaign: copying(COPY_PROVIDERS.campaign), ad_group: copying(COPY_PROVIDERS.ad_group), ad: copying(COPY_PROVIDERS.ad) }));
  registry.register(customerListTools(options.customerListProviders ?? CUSTOMER_LIST_PROVIDERS.filter(id => modules.some(module => module.provider.id === id && module.provider.customerLists))));
  return registry;
}

export async function createContext(options: CreateContextOptions = {}): Promise<AdportRuntime> {
  const providers = new ProviderRegistry();
  // An engine from the caller has its own policy, so a policy file on this machine does not concern it.
  const { policy, source } = options.engine ? { policy: options.engine.policy, source: 'caller' } : await loadPolicy(options.policyPath);
  const engine = options.engine ?? new PolicyEngine(policy);
  const credentials = new CredentialStore();
  const registry = createToolRegistry(options);
  for (const module of options.providerModules ?? []) providers.register(module.provider);
  const ctx: ToolContext = {
    providers,
    engine,
    credentials,
    authorizeToolCall: options.authorizeToolCall,
    findings: options.findings,
    media: options.media,
    monitoring: options.monitoring,
    brief: options.brief,
  };
  ctx.registry = registry;
  return { ctx, registry, policySource: source };
}
