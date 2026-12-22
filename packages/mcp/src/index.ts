import { McpServer, ResourceNotFoundError, ResourceTemplate } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import {
  TOOL_PROVIDERS,
  TOOL_CATEGORIES,
  TOOL_CATEGORY_IDS,
  classifyTool,
  AdportError,
  CredentialStore,
  createContext,
  selectRuntimeCatalog,
  nextPageArguments,
  toolProvider,
  writeOutput,
  type ToolCatalogMetadata,
  type ToolCategory,
  type ToolProfile,
  type ToolProvider,
  type ToolSelection,
  type AdportRuntime,
  type ProviderModule,
} from '@adport/core';
import { createGa4Module, createGscModule } from '@adport/provider-analytics';
import { createGtmModule } from '@adport/provider-gtm';
import { createGoogleModule } from '@adport/provider-google';
import { createMetaModule } from '@adport/provider-meta';
import { createTikTokModule } from '@adport/provider-tiktok';
import { createAppleModule } from '@adport/provider-apple';
import { createMicrosoftModule } from '@adport/provider-microsoft';
import { createRedditModule } from '@adport/provider-reddit';
import { createSnapchatModule } from '@adport/provider-snapchat';
import { createSpotifyModule } from '@adport/provider-spotify';
import { createPinterestModule } from '@adport/provider-pinterest';
import { createLinkedInModule } from '@adport/provider-linkedin';
import { createXModule } from '@adport/provider-x';
import { createOpenAIModule } from '@adport/provider-openai';
import { createGravityModule } from '@adport/provider-gravity';
import { createAmazonModule } from '@adport/provider-amazon';
import { createEbayModule } from '@adport/provider-ebay';
import { createMatomoModule } from '@adport/provider-matomo';
import { createPostHogModule } from '@adport/provider-posthog';
import packageJson from '../package.json';
import {
  ADPORT_SUMMARY_UI_URI,
  ADPORT_UI_HTML,
  ADPORT_UI_DOMAIN,
  ADPORT_UI_RESOURCE_DOMAINS,
  ADPORT_UI_URI,
  ADPORT_UI_VERSION,
  structuredResult,
  toolInvocationLabels,
  toolTitle,
  viewForTool,
} from './ui/index.js';

export const PROVIDER_IDS = TOOL_PROVIDERS;
export { ADPORT_UI_RESOURCE_DOMAINS };
const REVIEWED_CAMPAIGN_UI_URI = 'ui://adport/summary-card-v30.html';
const REVIEWED_CAMPAIGN_WIDGET_DESCRIPTION =
  'Shows the proposed campaign, approval status, and result. A preview does not create a campaign.';
// Old cards reference their original URI. Summary cards first shipped at v30 and skipped v31.
const uiVersions = Array.from({ length: ADPORT_UI_VERSION - 1 }, (_, i) => ADPORT_UI_VERSION - i);
export const ADPORT_UI_RESOURCE_URIS: readonly string[] = [
  ...uiVersions.map(v => `ui://adport/insight-card-v${v}.html`),
  ...uiVersions.filter(v => v === 30 || v >= 32).map(v => `ui://adport/summary-card-v${v}.html`),
];

const DEFAULT_MCP_ICONS = [{
  src: 'https://app.adport.dev/icon.svg?brand=orange-dot-v2',
  mimeType: 'image/svg+xml',
  sizes: ['any'],
}];

export interface AssembleRuntimeOptions {
  includeRawTools?: boolean;
  catalog?: ToolSelection;
}

export async function assembleRuntime(options: AssembleRuntimeOptions = {}): Promise<AdportRuntime> {
  // Reject stale demo configurations before discovering any real credentials.
  if (process.env.ADPORT_DEMO === 'true') {
    throw new AdportError('INVALID_INPUT', 'Demo mode has been removed. Unset ADPORT_DEMO before connecting to real providers.');
  }
  if ('includeMock' in options && options.includeMock === true) {
    throw new AdportError('INVALID_INPUT', 'Demo mode has been removed. Remove includeMock from the runtime options.');
  }
  const store = new CredentialStore();
  const modules: ProviderModule[] = [];
  for (const factory of [createGa4Module, createGscModule, createGtmModule, createGoogleModule, createMetaModule, createTikTokModule, createAppleModule, createMicrosoftModule, createRedditModule, createSnapchatModule, createSpotifyModule, createPinterestModule, createLinkedInModule, createXModule, createOpenAIModule, createMatomoModule, createPostHogModule, createGravityModule, createEbayModule, createAmazonModule]) {
    const module = await factory(store);
    if (module) modules.push(module);
  }
  const runtime = await createContext({ providerModules: modules });
  return selectRuntimeCatalog(runtime, options.catalog ?? { profile: 'full', providers: null }, options.includeRawTools ?? false);
}

export interface CreateServerOptions {
  runtime: AdportRuntime;
  catalog?: ToolSelection;
  /** Explicit local opt-in; production connectors always reject raw tools. */
  includeRawTools?: boolean;
  /** Transport-specific context, without redefining any provider tool. */
  instructions?: string;
  name?: string;
  version?: string;
  /** Brand icons advertised to MCP clients during initialization. */
  icons?: Array<{ src: string; mimeType?: string; sizes?: string[] }>;
  /** When set by a remote transport, only register tools authorized by this key. */
  scopes?: readonly string[];
  /**
   * Register tools blocked by a dynamic entitlement and return this structured
   * error when called. Missing credential scopes without a denial stay hidden.
   */
  scopeDenials?: Readonly<Record<string, ToolScopeDenial | undefined>>;
  /** Hosted transports can replace local CLI setup guidance, without changing the error code. */
  notConnectedMessage?: string;
  /** Hosted production must never serve synthetic results or demo tool definitions. */
  productionOnly?: boolean;
  /** Emit compact write/widget output schemas in tools/list while keeping full runtime payloads. */
  compactOutputSchemas?: boolean;
  /** Stateful local session mode: start with core tools and unlock toolsets on demand. */
  dynamicToolsets?: boolean;
  /** Host-specific sandbox domain; null lets the host choose its default origin. */
  uiDomain?: string | null;
  uiResourceDomains?: readonly string[];
  /** Exact private-storage origins used by in-widget signed uploads. */
  uiConnectDomains?: readonly string[];
}

export interface ToolScopeDenial {
  code: string;
  message: string;
  data?: Record<string, unknown>;
  /** Optional host callback only when a registered tool invocation is denied. */
  onDenied?: () => void;
}

type UiServerOptions = Pick<CreateServerOptions, 'name' | 'version' | 'icons' | 'uiDomain' | 'uiResourceDomains' | 'uiConnectDomains'>;

/** Static resources only. Business requests must use the normal registry server. */
export function createMcpUiServer({ name = 'adport', version = packageJson.version, icons = DEFAULT_MCP_ICONS, uiDomain = ADPORT_UI_DOMAIN, uiResourceDomains = ADPORT_UI_RESOURCE_DOMAINS, uiConnectDomains = [] }: UiServerOptions = {}): McpServer {
  const server = new McpServer({ name, version, ...(icons ? { icons } : {}) });
  registerUiResources(server, uiDomain, uiResourceDomains, uiConnectDomains);
  return server;
}

function registerUiResources(server: McpServer, uiDomain: string | null, uiResourceDomains: readonly string[], uiConnectDomains: readonly string[]): void {
  // Only creative galleries make direct upload requests or render provider media.
  // Summary cards can still display project logos from the hosted storage origin.
  const summaryDomains = uiResourceDomains.filter(domain => domain === ADPORT_UI_DOMAIN || uiConnectDomains.includes(domain));
  function metadata(uri: string) {
    const summary = uri.startsWith('ui://adport/summary-card-');
    return {
      ui: {
        ...(uiDomain ? { domain: uiDomain } : {}),
        prefersBorder: false,
        csp: { connectDomains: summary ? [] : [...uiConnectDomains], resourceDomains: summary ? summaryDomains : [...uiResourceDomains] },
      },
      ...(uiDomain?.startsWith('https://') ? { 'openai/widgetDomain': uiDomain } : {}),
      // A shared resource needs its own description so the publisher does not
      // fall back to the description of whichever tool references it first.
      ...(uri === REVIEWED_CAMPAIGN_UI_URI && uiDomain === ADPORT_UI_DOMAIN
        ? { 'openai/widgetDescription': REVIEWED_CAMPAIGN_WIDGET_DESCRIPTION } : {}),
    };
  }

  // Every old link serves the current HTML. Listing each one separately makes
  // clients that preload resources download the same widget dozens of times.
  // Keep every URI referenced by a live tool discoverable as a static resource.
  const published = new Set([ADPORT_UI_URI, ADPORT_SUMMARY_UI_URI, ...reviewedPublisherResources.values()]);
  const read = (uri: string) => {
    if (!ADPORT_UI_RESOURCE_URIS.includes(uri)) throw new ResourceNotFoundError(uri);
    return { contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: ADPORT_UI_HTML, _meta: metadata(uri) }] };
  };
  for (const uri of published) {
    const summary = uri.startsWith('ui://adport/summary-card-');
    const title = uri === ADPORT_UI_URI ? 'Adport insight card' : 'Adport insight card (previous URI)';
    registerAppResource(
      server, summary ? 'Adport summary card' : title, uri,
      { description: summary ? 'Adport results.' : 'Adport cards and creative previews.', _meta: metadata(uri) },
      async () => read(uri),
    );
  }
  for (const kind of ['insight', 'summary']) {
    const pattern = `ui://adport/${kind}-card-v{version}.html`;
    server.registerResource(
      `Adport ${kind} card compatibility links`,
      new ResourceTemplate(pattern, { list: undefined }),
      { description: 'Previously shared cards use the current widget.', mimeType: RESOURCE_MIME_TYPE, _meta: metadata(pattern) },
      async uri => read(uri.href),
    );
  }
}

// Describe the fields needed to distinguish preview from apply. The full
// provider result and widget payload still travel in structuredContent.
const hostedWriteOutput = z.looseObject({
  status: writeOutput.shape.status,
  applied: writeOutput.shape.applied,
  preview: z.looseObject(writeOutput.shape.preview.pick({ summary: true, serverValidated: true }).shape),
  pending_operation_id: z.string().optional(),
  expires_at: z.string().optional(),
  result: z.looseObject({}).optional(),
});
const reviewedCampaignWriteOutput = hostedWriteOutput.extend({
  expires_at: hostedWriteOutput.shape.expires_at.describe('Preview expiration.'),
});

// Preserve the title and widget visibility fields on previously reviewed definitions.
// Other hosted tools use annotation titles and default visibility to fit the catalog budget.
const explicitHostedTitle = new Set([
  'meta_create_campaign',
  'google_create_performance_max_campaign',
]);
const explicitHostedUiVisibility = new Set([
  ...explicitHostedTitle,
  'linkedin_get_sponsored_post',
]);

// OpenAI held these definition updates while keeping their cached versions live.
// Keep the reviewed resource aliases on the hosted publisher surface. Resource
// reads still serve the current renderer at those aliases, with their existing CSP.
const reviewedPublisherResources = new Map([
  ['meta_create_campaign', REVIEWED_CAMPAIGN_UI_URI],
  ['google_create_performance_max_campaign', REVIEWED_CAMPAIGN_UI_URI],
  ['reddit_ads', 'ui://adport/insight-card-v34.html'],
  ['pinterest_catalog_items', 'ui://adport/insight-card-v36.html'],
  ['x_preroll_ctas', 'ui://adport/insight-card-v36.html'],
  ['x_get_preroll_cta', 'ui://adport/insight-card-v36.html'],
]);

const DYNAMIC_BOOT_TOOLS = new Set([
  'accounts_list',
  'report',
  'capabilities_list',
  'audit_preview',
  'recommendations_list',
  'campaigns_list',
  'campaign_set_status',
  'campaign_set_budget',
]);

interface DynamicToolHandle {
  enabled: boolean;
  enable(): void;
  disable(): void;
}

interface DynamicToolEntry {
  name: string;
  namespace: string;
  sourceProviders?: readonly ToolProvider[];
  category: ToolCategory;
  exposure: ToolCatalogMetadata['exposure'];
  isBoot: boolean;
  handle: DynamicToolHandle;
}

export interface StdioCatalogOptions {
  catalog: ToolSelection;
  dynamicToolsets: boolean;
}

function readFlagValue(argv: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === flag) return argv[i + 1];
    if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
  }
  return undefined;
}

function parseCsvEnum<T extends string>(raw: string | undefined, allowed: readonly T[], label: string): T[] | null {
  if (raw === undefined) return null;
  const items = raw.split(',').map(part => part.trim()).filter(Boolean);
  for (const item of items) {
    if (!allowed.includes(item as T)) {
      throw new AdportError('INVALID_INPUT', `Unknown ${label}: ${item}`);
    }
  }
  return [...new Set(items)] as T[];
}

export function parseStdioCatalogOptions(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): StdioCatalogOptions {
  if (argv.some(arg => arg === '--demo' || arg.startsWith('--demo='))) {
    throw new AdportError('INVALID_INPUT', 'Demo mode has been removed. Remove --demo before connecting to real providers.');
  }
  const dynamicToolsets = argv.includes('--dynamic-toolsets')
    || env.ADPORT_MCP_DYNAMIC_TOOLSETS === 'true'
    || env.ADPORT_MCP_DYNAMIC_TOOLSETS === '1';
  const rawProfile = readFlagValue(argv, '--profile') ?? env.ADPORT_MCP_PROFILE;
  let profile: ToolProfile = dynamicToolsets ? 'full' : 'standard';
  if (rawProfile !== undefined) {
    if (!['reporting', 'standard', 'full'].includes(rawProfile)) {
      throw new AdportError('INVALID_INPUT', `Unknown MCP profile: ${rawProfile}`);
    }
    profile = rawProfile as ToolProfile;
  }
  const providers = parseCsvEnum(
    readFlagValue(argv, '--providers') ?? env.ADPORT_MCP_PROVIDERS,
    TOOL_PROVIDERS,
    'provider',
  );
  const categories = parseCsvEnum(
    readFlagValue(argv, '--categories') ?? env.ADPORT_MCP_CATEGORIES,
    TOOL_CATEGORY_IDS,
    'category',
  );
  return {
    catalog: { profile, providers, ...(categories ? { categories } : {}) },
    dynamicToolsets,
  };
}

/**
 * Thin adapter: every tool in the shared registry becomes an MCP tool.
 * No tool logic lives here. See the "one tool-definition layer" principle.
 */
export function createMcpServer({ runtime, catalog = { profile: 'full', providers: null }, includeRawTools = false, instructions, name = 'adport', version = packageJson.version, icons = DEFAULT_MCP_ICONS, scopes, scopeDenials, notConnectedMessage, productionOnly = false, compactOutputSchemas = productionOnly, dynamicToolsets = false, uiDomain = ADPORT_UI_DOMAIN, uiResourceDomains = ADPORT_UI_RESOURCE_DOMAINS, uiConnectDomains = [] }: CreateServerOptions): McpServer {
  if (productionOnly && dynamicToolsets) {
    throw new AdportError('POLICY_VIOLATION', 'Dynamic toolsets are only available on stateful local MCP sessions, not on the hosted production connector.');
  }
  if (productionOnly && (runtime.dataSource === 'synthetic'
    || runtime.ctx.providers.list().some(provider => !PROVIDER_IDS.includes(provider.id as typeof PROVIDER_IDS[number]))
    || runtime.registry.list().some(tool => /^(demo|mock|synthetic)(_|$)/.test(tool.name) || /^(demo|mock|synthetic)$/.test(tool.namespace)))) {
    throw new AdportError('POLICY_VIOLATION', 'Demo tools and synthetic runtimes are not available on the production connector.');
  }
  runtime = selectRuntimeCatalog(runtime, catalog, includeRawTools && !productionOnly);
  const provenance = (value: unknown): unknown => runtime.dataSource === 'synthetic'
    ? { ...(value && typeof value === 'object' && !Array.isArray(value) ? value : { value }), data_source: 'synthetic' }
    : value;
  const server = new McpServer(
    { name, version, ...(icons ? { icons } : {}) },
    { instructions, ...(dynamicToolsets ? { capabilities: { tools: { listChanged: true } } } : {}) },
  );
  registerUiResources(server, uiDomain, uiResourceDomains, uiConnectDomains);
  const widgetArguments = z.object({ arguments: z.record(z.string(), z.unknown()) }).optional();
  const dynamicEntries: DynamicToolEntry[] = [];
  for (const tool of runtime.registry.list()) {
    // Hosted directory tools must expose each operation explicitly. Keep generic
    // dispatchers in the local CLI/stdio registry, never as a hosted escape hatch.
    if (productionOnly && (tool.name === 'recommendation_apply' || /_api_(read|create|update|delete|remove)$/.test(tool.name))) continue;
    const requiredScope = tool.annotations.readOnly ? 'tools:read' : 'tools:write';
    const scopeDenial = scopes && !scopes.includes(requiredScope) ? scopeDenials?.[requiredScope] : undefined;
    if (scopes && !scopes.includes(requiredScope) && !scopeDenial) continue;
    const view = tool.presentation ?? viewForTool(tool.name, tool.annotations.readOnly ?? false);
    const reviewedUri = productionOnly && uiDomain === ADPORT_UI_DOMAIN ? reviewedPublisherResources.get(tool.name) : undefined;
    const reviewedCampaign = reviewedUri === REVIEWED_CAMPAIGN_UI_URI;
    const resourceUri = reviewedUri ?? (productionOnly && view !== 'creatives' ? ADPORT_SUMMARY_UI_URI : ADPORT_UI_URI);
    const canRefresh = tool.annotations.readOnly && (view === 'creatives' || view === 'records' || tool.pagination !== undefined);
    const canPage = canRefresh && tool.pagination !== undefined;
    // MCP structuredContent must be an object. Preserve legacy raw arrays in
    // text/CLI results, exposing their declared schema under a value envelope.
    const wrapOutput = !!tool.output && !(tool.output instanceof z.ZodObject);
    const output = compactOutputSchemas && tool.output === writeOutput
      ? (reviewedCampaign ? reviewedCampaignWriteOutput : hostedWriteOutput) : tool.output;
    const objectOutput = output
      ? output instanceof z.ZodObject ? output : z.object({ value: output })
      : undefined;
    const definition = productionOnly ? tool.hosted ?? tool : tool;
    // Preserve the reviewed preview instructions without changing the registry
    // schema, write handler, or compact metadata on the rest of the catalog.
    const { account_id: accountId, project_id: projectId, pending_operation_id: pendingId } = definition.input.shape;
    const description = reviewedCampaign
      ? definition.description.replace(/\n\nApply with IDENTICAL arguments and the ID from preview\.$/,
        '\n\nOmit pending_operation_id to preview. To apply, repeat IDENTICAL arguments with the returned ID.')
      : definition.description;
    const inputSchema = reviewedCampaign
      ? definition.input.safeExtend({
        ...(accountId instanceof z.ZodString ? { account_id: accountId.describe('Target account id') } : {}),
        ...(projectId instanceof z.ZodOptional ? { project_id: projectId.describe('From projects_list; required with multiple projects.') } : {}),
        ...(pendingId instanceof z.ZodOptional ? { pending_operation_id: pendingId.describe('Omit to get a dry-run preview; pass the returned id to apply.') } : {}),
      })
      : definition.input;
    const title = toolTitle(tool.name);
    const config = {
      ...(!productionOnly || explicitHostedTitle.has(tool.name) ? { title } : {}),
      description: scopeDenial
        ? `${description}\n\nUnavailable on the current plan: ${scopeDenial.message}`
        : description,
      inputSchema,
      ...(objectOutput ? { outputSchema: objectOutput.extend({
        ...(view ? { _adport: compactOutputSchemas ? z.looseObject({}) : z.object({
          tool: z.literal(tool.name), view: z.literal(view), providerNames: z.record(z.string(), z.string()),
          provider: z.string().optional(), accountId: z.string().optional(),
          ...(tool.pagination ? { pagination: z.object({ cursorInput: z.string() }).optional() } : {}),
          ...(view === 'operation' ? { approval: widgetArguments } : {}),
          context: z.object({ project_id: z.string() }).optional(),
          capabilities: z.object({ can_write: z.boolean() }).optional(),
          ...(canRefresh ? { refresh: widgetArguments } : {}),
          ...(canPage ? { next: widgetArguments } : {}),
        }) } : {}),
        ...(runtime.dataSource === 'synthetic' ? { data_source: z.literal('synthetic') } : {}),
      }) } : {}),
      annotations: {
        title,
        readOnlyHint: tool.annotations.readOnly ?? false,
        destructiveHint: tool.annotations.destructive ?? false,
        openWorldHint: tool.annotations.openWorld ?? false,
      },
      _meta: {
        ...(!productionOnly ? { 'adport/catalog': tool.catalog ?? {} } : {}),
        ...(tool.fileInputs?.length ? { 'openai/fileParams': [...tool.fileInputs] } : {}),
      },
    };
    const callback = async (args: Record<string, unknown>) => {
      const platform = toolProvider(tool, args);
      const descriptor = {
        ...(typeof platform === 'string' && PROVIDER_IDS.includes(platform as typeof PROVIDER_IDS[number]) ? { provider: platform } : {}),
        ...(typeof args.account_id === 'string' ? { accountId: args.account_id } : {}),
        ...(tool.pagination ? { pagination: { cursorInput: tool.pagination.cursorInput } } : {}),
      };
      if (scopeDenial) {
        try { scopeDenial.onDenied?.(); } catch { /* Host side effects cannot change the denial. */ }
        const payload = provenance({
          error: scopeDenial.code,
          code: scopeDenial.code,
          message: scopeDenial.message,
          ...scopeDenial.data,
        });
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify(payload, null, 2),
          }],
          // SDK clients validate structuredContent even on isError responses.
          // Errors use JSON text (also consumed by the widget), never a fake
          // success object to satisfy the advertised output schema.
          isError: true,
          _meta: { adport: { tool: tool.name, view, ...descriptor } },
        };
      }
      try {
        const rawResult = await runtime.registry.call(tool.name, args, runtime.ctx);
        const result = provenance(rawResult);
        const structured = provenance(wrapOutput ? { value: rawResult } : rawResult);
        const rawObject = rawResult && typeof rawResult === 'object' && !Array.isArray(rawResult)
          ? rawResult as Record<string, unknown> : {};
        const nestedResult = rawObject.result && typeof rawObject.result === 'object' && !Array.isArray(rawObject.result)
          ? rawObject.result as Record<string, unknown> : {};
        const pending = rawObject.pending_operation_id ?? nestedResult.pending_operation_id;
        const dashboardApproval = Boolean(rawObject.dashboard_approval_url ?? nestedResult.dashboard_approval_url);
        const privateArguments = [...(tool.sensitiveInputs ?? []), ...(tool.fileInputs ?? [])].some(path => {
          let current: unknown = args;
          for (const key of path.split('.')) {
            if (!current || typeof current !== 'object' || !Object.hasOwn(current, key)) return false;
            current = (current as Record<string, unknown>)[key];
          }
          return current !== undefined;
        });
        const approval = view === 'operation' && typeof pending === 'string' && !args.pending_operation_id && !privateArguments
          ? { arguments: { ...args } }
          : undefined;
        const nextArgs = !privateArguments && canPage ? nextPageArguments(tool, args, rawObject) : undefined;
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
          ...(view ? { structuredContent: structuredResult(tool.name, view, structured, approval, typeof args.project_id === 'string' ? { project_id: args.project_id } : undefined, { can_write: !dashboardApproval && (!scopes || scopes.includes('tools:write')) }, !privateArguments && canRefresh ? { arguments: Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'pending_operation_id')) } : undefined, nextArgs ? { arguments: nextArgs } : undefined, descriptor) }
            : tool.output ? { structuredContent: structured as Record<string, unknown> } : {}),
        };
      } catch (err) {
        const planLimit = err instanceof AdportError && err.code === 'PLAN_LIMIT'
          && err.details && typeof err.details === 'object' && 'planLimit' in err.details
          ? err.details.planLimit : undefined;
        const payload = provenance(
          err instanceof AdportError
            ? { ...err.toJSON(), ...(planLimit ? { code: 'PLAN_LIMIT', planLimit } : {}), ...(err.code === 'NOT_CONNECTED' && notConnectedMessage && !(err.details && typeof err.details === 'object' && 'connection_recovery' in err.details) ? { message: notConnectedMessage } : {}) }
            : {
              error: 'INTERNAL',
              // Unexpected exceptions can contain credentials or private paths.
              // Do not imply that a failed response means a write was not applied.
              message: 'Adport could not complete this request. If this was a write, check its status before retrying. Contact support if the problem persists.',
            });
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
          isError: true,
          _meta: { adport: { tool: tool.name, view, ...descriptor } },
        };
      }
    };
    const handle: DynamicToolHandle = view
      ? (() => {
        const labels = toolInvocationLabels(view);
        return registerAppTool(server, tool.name, {
          ...config,
          _meta: {
            ...config._meta,
            ui: !productionOnly || explicitHostedUiVisibility.has(tool.name)
              ? { resourceUri, visibility: ['model', 'app'] }
              : { resourceUri },
            'openai/widgetAccessible': true,
            'openai/outputTemplate': resourceUri,
            ...(!productionOnly ? {
              'openai/toolInvocation/invoking': labels.invoking,
              'openai/toolInvocation/invoked': labels.invoked,
            } : {}),
          },
        }, callback);
      })()
      : server.registerTool(tool.name, config, callback);
    if (dynamicToolsets) {
      const metadata = tool.catalog ?? classifyTool(tool.name, tool.namespace);
      const isBoot = DYNAMIC_BOOT_TOOLS.has(tool.name);
      if (!isBoot) handle.disable();
      dynamicEntries.push({
        name: tool.name,
        namespace: tool.namespace,
        sourceProviders: tool.sourceProviders,
        category: metadata.category,
        exposure: metadata.exposure,
        isBoot,
        handle,
      });
    }
  }
  if (dynamicToolsets) {
    registerDynamicToolsetControls(server, dynamicEntries);
  }
  return server;
}

function registerDynamicToolsetControls(server: McpServer, entries: readonly DynamicToolEntry[]): void {
  const activeCount = () => entries.filter(entry => entry.handle.enabled).length + 3;
  const matchEntries = (provider?: ToolProvider, category?: ToolCategory) => entries.filter(entry =>
    (!provider || entry.namespace === provider || entry.sourceProviders?.includes(provider))
    && (!category || entry.category === category));
  const toolsetInput = z.strictObject({
    provider: z.enum(TOOL_PROVIDERS).optional().describe('Platform namespace to target, e.g. "google" or "meta".'),
    category: z.enum(TOOL_CATEGORY_IDS).optional().describe('Category to target, e.g. "audiences", "creatives", or "measurement".'),
  });

  server.registerTool('toolsets_list', {
    title: 'List available toolsets',
    description: 'List local Adport toolsets grouped by provider and category, showing which toolsets are currently enabled.',
    inputSchema: z.strictObject({
      provider: z.enum(TOOL_PROVIDERS).optional(),
      category: z.enum(TOOL_CATEGORY_IDS).optional(),
    }),
    annotations: { title: 'List available toolsets', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async (input) => {
    const groups = new Map<string, { provider: string; category: ToolCategory; label: string; tool_count: number; enabled_count: number; sample_tools: string[] }>();
    for (const entry of matchEntries(input.provider, input.category)) {
      const key = `${entry.namespace}:${entry.category}`;
      let group = groups.get(key);
      if (!group) {
        group = {
          provider: entry.namespace,
          category: entry.category,
          label: TOOL_CATEGORIES[entry.category],
          tool_count: 0,
          enabled_count: 0,
          sample_tools: [],
        };
        groups.set(key, group);
      }
      group.tool_count++;
      if (entry.handle.enabled) group.enabled_count++;
      if (group.sample_tools.length < 5) group.sample_tools.push(entry.name);
    }
    const toolsets = [...groups.values()]
      .map(group => ({ ...group, enabled: group.enabled_count === group.tool_count }))
      .sort((a, b) => a.provider.localeCompare(b.provider) || a.category.localeCompare(b.category));
    const payload = { toolsets, active_tools: activeCount(), total_tools: entries.length + 3 };
    return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }], structuredContent: payload };
  });

  server.registerTool('toolset_enable', {
    title: 'Enable toolset',
    description: 'Enable tools matching a provider and/or category for this local MCP session and notify the client.',
    inputSchema: toolsetInput,
    annotations: { title: 'Enable toolset', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async (input) => {
    if (!input.provider && !input.category) {
      const errPayload = { error: 'INVALID_INPUT', message: 'Specify at least one of provider or category.' };
      return { content: [{ type: 'text' as const, text: JSON.stringify(errPayload, null, 2) }], isError: true };
    }
    const matched = matchEntries(input.provider, input.category);
    const newlyEnabled: string[] = [];
    for (const entry of matched) {
      if (!entry.handle.enabled) {
        entry.handle.enable();
        newlyEnabled.push(entry.name);
      }
    }
    if (newlyEnabled.length > 0) server.sendToolListChanged();
    const payload = {
      enabled_tools: newlyEnabled,
      newly_enabled_count: newlyEnabled.length,
      matched_tools: matched.length,
      active_tools: activeCount(),
    };
    return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }], structuredContent: payload };
  });

  server.registerTool('toolset_disable', {
    title: 'Disable toolset',
    description: 'Disable non-core tools matching a provider and/or category for this local MCP session and notify the client.',
    inputSchema: toolsetInput,
    annotations: { title: 'Disable toolset', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async (input) => {
    if (!input.provider && !input.category) {
      const errPayload = { error: 'INVALID_INPUT', message: 'Specify at least one of provider or category.' };
      return { content: [{ type: 'text' as const, text: JSON.stringify(errPayload, null, 2) }], isError: true };
    }
    const disabled: string[] = [];
    for (const entry of matchEntries(input.provider, input.category)) {
      if (!entry.isBoot && entry.handle.enabled) {
        entry.handle.disable();
        disabled.push(entry.name);
      }
    }
    if (disabled.length > 0) server.sendToolListChanged();
    const payload = {
      disabled_tools: disabled,
      disabled_count: disabled.length,
      active_tools: activeCount(),
    };
    return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }], structuredContent: payload };
  });
}

export interface RunStdioOptions {
  version?: string;
  includeRawTools?: boolean;
  catalog?: ToolSelection;
  dynamicToolsets?: boolean;
  compactOutputSchemas?: boolean;
}

export async function runStdioServer(
  runtime: AdportRuntime,
  versionOrOptions?: string | RunStdioOptions,
  includeRawTools = false,
): Promise<void> {
  const opts: RunStdioOptions = typeof versionOrOptions === 'object' && versionOrOptions !== null
    ? versionOrOptions
    : { version: versionOrOptions, includeRawTools };
  const catalog = opts.catalog ?? { profile: 'full', providers: null };
  const compactOutputSchemas = opts.compactOutputSchemas ?? true;
  const rawTools = opts.includeRawTools ?? includeRawTools;
  serveStdio(() => createMcpServer({
    runtime,
    version: opts.version,
    includeRawTools: rawTools,
    catalog,
    dynamicToolsets: opts.dynamicToolsets,
    compactOutputSchemas,
  }));
  const count = opts.dynamicToolsets
    ? runtime.registry.list().filter(tool => DYNAMIC_BOOT_TOOLS.has(tool.name)).length + 3
    : runtime.registry.list().length;
  // stdout is the protocol channel; stderr is for humans.
  console.error(`adport MCP server on stdio (${count} tools${opts.dynamicToolsets ? ' at boot (dynamic toolsets)' : ''}, profile: ${catalog.profile}, policy: ${runtime.policySource})`);
  if (runtime.ctx.providers.list().length === 0) {
    console.error('No ad providers connected. Run `adport connect <provider>` or configure provider environment variables.');
  }
}
