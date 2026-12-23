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
  type ApprovalStatus,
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
  CARD_INSTRUCTIONS,
  showsCard,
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
  for (const factory of [createGa4Module, createGscModule, createGtmModule, createGoogleModule, createMetaModule, createTikTokModule, createAppleModule, createMicrosoftModule, createRedditModule, createSnapchatModule, createSpotifyModule, createPinterestModule, createLinkedInModule, createXModule, createOpenAIModule, createMatomoModule, createPostHogModule, createGravityModule, createEbayModule]) {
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
  /** Read where a preview stands, within what this caller may see. Defaults to the runtime's policy engine. */
  approvalState?: (pendingId: string) => Promise<ApprovalStatus | undefined>;
}

export interface ToolScopeDenial {
  code: string;
  message: string;
  data?: Record<string, unknown>;
  /** Optional host callback only when a registered tool invocation is denied. */
  onDenied?: () => void;
}

type UiServerOptions = Pick<CreateServerOptions, 'name' | 'version' | 'icons' | 'uiDomain' | 'uiResourceDomains' | 'uiConnectDomains' | 'approvalState'>;

/** Card resources only. Business requests must use the normal registry server. */
export function createMcpUiServer({ name = 'adport', version = packageJson.version, icons = DEFAULT_MCP_ICONS, uiDomain = ADPORT_UI_DOMAIN, uiResourceDomains = ADPORT_UI_RESOURCE_DOMAINS, uiConnectDomains = [], approvalState }: UiServerOptions = {}): McpServer {
  const server = new McpServer({ name, version, ...(icons ? { icons } : {}) });
  registerUiResources(server, uiDomain, uiResourceDomains, uiConnectDomains);
  if (approvalState) registerApprovalState(server, approvalState);
  return server;
}

// Claude Code lets a card read only ui:// resources.
const APPROVAL_URI = /^ui:\/\/adport\/approvals\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const isApprovalStateUri = (uri: string): boolean => APPROVAL_URI.test(uri);

/**
 * A resource, not a tool: hosts read it for a card without asking the user, it
 * stays out of the model's tool list, and it can never apply anything.
 */
function registerApprovalState(server: McpServer, read: (pendingId: string) => Promise<ApprovalStatus | undefined>): void {
  server.registerResource(
    'Adport approval state',
    new ResourceTemplate('ui://adport/approvals/{id}', { list: undefined }),
    { description: 'Whether a change preview can still be applied, and why a used one changed nothing.', mimeType: 'application/json' },
    async uri => {
      const id = APPROVAL_URI.exec(uri.href)?.[1], status = id && await read(id);
      if (!status) throw new ResourceNotFoundError(uri.href);
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(status) }] };
    },
  );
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
  // Only tools on Adport's own widget domain use the reviewed aliases. Claude
  // gets no widget domain, and its directory review adds up every listed page.
  const published = new Set([ADPORT_UI_URI, ADPORT_SUMMARY_UI_URI,
    ...(uiDomain === ADPORT_UI_DOMAIN ? reviewedPublisherResources.values() : [])]);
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

// Preserve full read output schemas only where external publisher contracts
// assert nested output fields.
const fullCompactReadOutput = new Set([
  'media_inspect_file',
  'linkedin_videos',
]);

function compactOutputNode(schema: z.ZodType, depth: number, maxDepth: number): z.ZodType {
  if (schema instanceof z.ZodOptional) return compactOutputNode(schema.unwrap() as z.ZodType, depth, maxDepth).optional();
  if (schema instanceof z.ZodNullable) return compactOutputNode(schema.unwrap() as z.ZodType, depth, maxDepth).nullable();
  if (schema instanceof z.ZodDefault) return compactOutputNode(schema.unwrap() as z.ZodType, depth, maxDepth).optional();
  if (schema instanceof z.ZodObject) {
    if (depth >= maxDepth) return z.looseObject({});
    const shape: Record<string, z.ZodType> = {};
    for (const [key, field] of Object.entries(schema.shape)) {
      shape[key] = compactOutputNode(field as z.ZodType, depth + 1, maxDepth);
    }
    return z.looseObject(shape);
  }
  if (schema instanceof z.ZodArray) {
    return z.array(compactOutputNode(schema.element as z.ZodType, depth + 1, maxDepth));
  }
  if (schema instanceof z.ZodRecord) {
    return z.record(z.string(), depth >= maxDepth ? z.unknown() : compactOutputNode(schema.valueType as z.ZodType, depth + 1, maxDepth));
  }
  if (schema instanceof z.ZodUnion) {
    if (depth >= maxDepth) return z.unknown();
    const options = (schema.options as readonly z.ZodType[]).map(option => compactOutputNode(option, depth + 1, maxDepth));
    return options.length >= 2 ? z.union(options as [z.ZodType, z.ZodType, ...z.ZodType[]]) : options[0] ?? z.unknown();
  }
  if (schema instanceof z.ZodString) return z.string();
  if (schema instanceof z.ZodNumber) return schema.isInt ? z.number().int() : z.number();
  if (schema instanceof z.ZodBoolean) return z.boolean();
  if (schema instanceof z.ZodNull) return z.null();
  if (schema instanceof z.ZodLiteral || schema instanceof z.ZodEnum) return schema;
  return z.unknown();
}

function compactReadOutput(schema: z.ZodObject<z.ZodRawShape>): z.ZodObject<z.ZodRawShape> {
  return compactOutputNode(schema, 0, 1) as z.ZodObject<z.ZodRawShape>;
}

const DYNAMIC_TOOLSET_NAMESPACES = ['core', 'audit', 'campaigns', 'audiences', 'analytics', ...TOOL_PROVIDERS] as const;
type DynamicToolsetNamespace = (typeof DYNAMIC_TOOLSET_NAMESPACES)[number];

const DYNAMIC_BOOT_TOOLS = new Set([
  'accounts_list',
  'report',
  'capabilities_list',
  'audit_preview',
  'recommendations_list',
  'campaigns_list',
  'campaign_set_status',
  'campaign_set_budget',
  'ad_groups_list',
  'ad_group_set_status',
  'ad_group_set_budget',
  'ads_list',
  'ad_set_status',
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
  description: string;
  readOnly: boolean;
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
export function createMcpServer({ runtime, catalog = { profile: 'full', providers: null }, includeRawTools = false, instructions, name = 'adport', version = packageJson.version, icons = DEFAULT_MCP_ICONS, scopes, scopeDenials, notConnectedMessage, productionOnly = false, compactOutputSchemas = productionOnly, dynamicToolsets = false, uiDomain = ADPORT_UI_DOMAIN, uiResourceDomains = ADPORT_UI_RESOURCE_DOMAINS, uiConnectDomains = [], approvalState = id => runtime.ctx.engine.approvalState(id) }: CreateServerOptions): McpServer {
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
  const serverInstructions = [
    instructions,
    dynamicToolsets
      ? 'This local session uses dynamic toolsets. Use toolsets_list (with optional query) to find specialist tools and toolset_enable (with exact tools, provider, or category) to unlock only what is needed.'
      : undefined,
    runtime.registry.list().some(tool => tool.name === 'report') ? CARD_INSTRUCTIONS : undefined,
  ].filter(Boolean).join(' ') || undefined;
  const server = new McpServer(
    { name, version, ...(icons ? { icons } : {}) },
    { instructions: serverInstructions, ...(dynamicToolsets ? { capabilities: { tools: { listChanged: true } } } : {}) },
  );
  registerUiResources(server, uiDomain, uiResourceDomains, uiConnectDomains);
  registerApprovalState(server, approvalState);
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
    const rawObjectOutput = output
      ? output instanceof z.ZodObject ? output : z.object({ value: output })
      : undefined;
    const objectOutput = rawObjectOutput && compactOutputSchemas && tool.output !== writeOutput && !fullCompactReadOutput.has(tool.name)
      ? compactReadOutput(rawObjectOutput)
      : rawObjectOutput;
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
            ? { ...err.toJSON(), ...(planLimit ? { code: 'PLAN_LIMIT', planLimit } : {}), ...(err.code === 'NOT_CONNECTED' && notConnectedMessage && !(err.details && typeof err.details === 'object' && ('connection_recovery' in err.details || 'missing_permission' in err.details)) ? { message: notConnectedMessage } : {}) }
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
    const handle: DynamicToolHandle = showsCard(tool.name, view)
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
        description,
        readOnly: tool.annotations.readOnly ?? false,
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
  const byName = new Map(entries.map(entry => [entry.name, entry]));
  const matchEntries = (provider?: DynamicToolsetNamespace, category?: ToolCategory) => entries.filter(entry =>
    (!provider || entry.namespace === provider || entry.sourceProviders?.includes(provider as ToolProvider))
    && (!category || entry.category === category));
  const toolsetInput = z.strictObject({
    tools: z.array(z.string().min(1)).min(1).max(50).optional().describe('Exact tool names to target (prefer this to keep context lean).'),
    provider: z.enum(DYNAMIC_TOOLSET_NAMESPACES).optional().describe('Platform or core namespace to target, e.g. "google", "meta", "audit", or "core".'),
    category: z.enum(TOOL_CATEGORY_IDS).optional().describe('Category to target, e.g. "audiences", "creatives", or "measurement".'),
  });

  server.registerTool('toolsets_list', {
    title: 'List or search available toolsets',
    description: 'List local Adport toolsets grouped by namespace and category, or search individual tools by keyword so you can enable only the exact tools needed.',
    inputSchema: z.strictObject({
      query: z.string().trim().min(1).max(200).optional().describe('Keywords (e.g. "lookalike audience", "offline conversion", "negative keyword") to find exact tool names.'),
      provider: z.enum(DYNAMIC_TOOLSET_NAMESPACES).optional(),
      category: z.enum(TOOL_CATEGORY_IDS).optional(),
      limit: z.number().int().min(1).max(50).default(15).describe('Maximum matching tools to return when query is provided.'),
    }),
    annotations: { title: 'List or search available toolsets', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async (input) => {
    const filtered = matchEntries(input.provider, input.category);
    const groups = new Map<string, { provider: string; category: ToolCategory; label: string; tool_count: number; enabled_count: number; sample_tools: string[] }>();
    for (const entry of filtered) {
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

    let matching_tools: Array<{ name: string; provider: string; category: ToolCategory; read_only: boolean; enabled: boolean; description: string }> | undefined;
    let total_matches: number | undefined;
    if (input.query) {
      const tokens = (input.query.toLowerCase().match(/[a-z0-9]+/g) ?? [])
        .filter(word => !['a', 'an', 'the', 'to', 'for', 'and', 'with', 'my', 'how', 'can', 'i'].includes(word))
        .map(word => word.length > 4 && word.endsWith('s') ? word.slice(0, -1) : word);
      const ranked = filtered
        .map(entry => {
          const text = `${entry.name.replaceAll('_', ' ')} ${entry.namespace} ${entry.category} ${entry.description}`.toLowerCase();
          const score = tokens.reduce((sum, token) => sum + (entry.name.includes(token) ? 2 : text.includes(token) ? 1 : 0), 0);
          return { entry, score };
        })
        .filter(item => !tokens.length || item.score > 0)
        .sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
      total_matches = ranked.length;
      matching_tools = ranked.slice(0, input.limit).map(({ entry }) => ({
        name: entry.name,
        provider: entry.namespace,
        category: entry.category,
        read_only: entry.readOnly,
        enabled: entry.handle.enabled,
        description: entry.description.slice(0, 180),
      }));
    }

    const payload = {
      toolsets,
      ...(matching_tools ? { matching_tools, total_matches } : {}),
      active_tools: activeCount(),
      total_tools: entries.length + 3,
    };
    return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }], structuredContent: payload };
  });

  server.registerTool('toolset_enable', {
    title: 'Enable toolset or tools',
    description: 'Enable exact tools by name and/or tools matching a provider/category for this local MCP session and notify the client.',
    inputSchema: toolsetInput,
    annotations: { title: 'Enable toolset or tools', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async (input) => {
    if (!input.tools?.length && !input.provider && !input.category) {
      const errPayload = { error: 'INVALID_INPUT', message: 'Specify at least one of tools, provider, or category.' };
      return { content: [{ type: 'text' as const, text: JSON.stringify(errPayload, null, 2) }], isError: true };
    }
    const unknown = (input.tools ?? []).filter(name => !byName.has(name));
    if (unknown.length > 0) {
      const errPayload = { error: 'INVALID_INPUT', message: `Unknown tool(s): ${unknown.join(', ')}` };
      return { content: [{ type: 'text' as const, text: JSON.stringify(errPayload, null, 2) }], isError: true };
    }
    const targetSet = new Set<DynamicToolEntry>();
    for (const name of input.tools ?? []) targetSet.add(byName.get(name)!);
    if (input.provider || input.category) {
      for (const entry of matchEntries(input.provider, input.category)) targetSet.add(entry);
    }
    const matched = [...targetSet];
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
    title: 'Disable toolset or tools',
    description: 'Disable non-core tools by exact name and/or matching a provider/category for this local MCP session and notify the client.',
    inputSchema: toolsetInput,
    annotations: { title: 'Disable toolset or tools', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async (input) => {
    if (!input.tools?.length && !input.provider && !input.category) {
      const errPayload = { error: 'INVALID_INPUT', message: 'Specify at least one of tools, provider, or category.' };
      return { content: [{ type: 'text' as const, text: JSON.stringify(errPayload, null, 2) }], isError: true };
    }
    const unknown = (input.tools ?? []).filter(name => !byName.has(name));
    if (unknown.length > 0) {
      const errPayload = { error: 'INVALID_INPUT', message: `Unknown tool(s): ${unknown.join(', ')}` };
      return { content: [{ type: 'text' as const, text: JSON.stringify(errPayload, null, 2) }], isError: true };
    }
    const targetSet = new Set<DynamicToolEntry>();
    for (const name of input.tools ?? []) targetSet.add(byName.get(name)!);
    if (input.provider || input.category) {
      for (const entry of matchEntries(input.provider, input.category)) targetSet.add(entry);
    }
    const disabled: string[] = [];
    for (const entry of targetSet) {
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

export { PROVIDER_LOGOS } from './ui/provider-logos.js';
