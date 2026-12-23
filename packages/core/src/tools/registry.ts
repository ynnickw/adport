import { z } from 'zod';
import type { CredentialStore } from '../credentials/store.js';
import type { FindingsRepository } from '../audit/store.js';
import { AdportError } from '../errors.js';
import type { PolicyEngine } from '../policy/engine.js';
import type { ProviderRegistry } from '../provider.js';
import type { MediaLibrary } from '../media.js';
import type { BriefService } from '../brief.js';
import type { MonitoringService } from '../monitoring.js';
import { classifyTool, type ToolCatalogMetadata, type ToolProvider, type ToolSelection } from './catalog.js';

export interface ToolCatalogContext {
  tools: readonly AnyToolDefinition[];
  selection: ToolSelection;
  connectedProviders: readonly string[];
  includeRawTools: boolean;
  canWrite?: boolean;
  manageAccessUrl?: string;
  excludedTools?: readonly string[];
}

export interface ToolAnnotations {
  readOnly?: boolean;
  destructive?: boolean;
  openWorld?: boolean;
}

export interface ToolContext {
  providers: ProviderRegistry;
  engine: PolicyEngine;
  credentials: CredentialStore;
  /** Set by createContext; lets tools invoke other tools (e.g. recommendation_apply). */
  registry?: ToolRegistry;
  /** Hosted adapters may enforce tenant/account entitlements before handlers run. */
  authorizeToolCall?: (tool: AnyToolDefinition, input: Record<string, unknown>) => void | Promise<void>;
  /** Hosted runtimes inject a tenant-scoped findings repository. */
  findings?: FindingsRepository;
  media?: MediaLibrary;
  /** Hosted projects with a scheduler inject alerts and report schedules. */
  monitoring?: MonitoringService;
  /** Hosted projects inject what they agreed with their client. */
  brief?: BriefService;
  /** Metadata discovery never invokes hidden handlers or changes access. */
  catalog?: ToolCatalogContext;
}

export interface AnyToolDefinition {
  name: string;
  /** Grouping key used for config-based enable/disable ("core", "mock", "google", ...). */
  namespace: string;
  /** Platforms served by a single shared tool. */
  sourceProviders?: readonly ToolProvider[];
  /** Narrow the input to some platforms when provider is not a top-level field. */
  inputForProviders?: (providers: readonly ToolProvider[]) => z.ZodObject<z.ZodRawShape>;
  catalog?: ToolCatalogMetadata;
  description: string;
  input: z.ZodObject<z.ZodRawShape>;
  /** A narrower input contract for hosted MCP clients. */
  hosted?: Pick<AnyToolDefinition, 'description' | 'input'>;
  /** A narrower contract advertised and enforced for Standard connections. */
  standard?: Pick<AnyToolDefinition, 'description' | 'input'>;
  /** Successful result contract, shared by all transports. Errors use their own envelope. */
  output?: z.ZodType;
  annotations: ToolAnnotations;
  /** Optional presentation shared by hosted and local MCP adapters. */
  presentation?: 'creatives' | 'planning' | 'records' | 'receipt';
  /** Input field receiving the result's native next_cursor. Read-only tools only. */
  pagination?: { cursorInput: string; cursorOutput?: string };
  /** Top-level host file inputs, declared once for transport adapters. */
  fileInputs?: readonly string[];
  /** Dot paths whose presence prevents adapters from echoing arguments into widget approvals. */
  sensitiveInputs?: readonly string[];
  /** Top-level account ID/string-array inputs subject to project scope and policy. */
  additionalAccountInputs?: readonly string[];
  handler: (input: never, ctx: ToolContext) => Promise<unknown>;
}

export function toolProvider(tool: Pick<AnyToolDefinition, 'namespace' | 'sourceProviders'>, input: Record<string, unknown>): string {
  return tool.sourceProviders && typeof input.provider === 'string' ? input.provider : tool.namespace;
}

export function defineTool<S extends z.ZodObject<z.ZodRawShape>>(def: {
  name: string;
  namespace: string;
  /** Platforms served by a single shared tool. */
  sourceProviders?: readonly ToolProvider[];
  inputForProviders?: AnyToolDefinition['inputForProviders'];
  description: string;
  input: S;
  hosted?: AnyToolDefinition['hosted'];
  standard?: AnyToolDefinition['standard'];
  output?: z.ZodType;
  annotations?: ToolAnnotations;
  presentation?: AnyToolDefinition['presentation'];
  pagination?: AnyToolDefinition['pagination'];
  fileInputs?: AnyToolDefinition['fileInputs'];
  sensitiveInputs?: AnyToolDefinition['sensitiveInputs'];
  additionalAccountInputs?: AnyToolDefinition['additionalAccountInputs'];
  catalog?: ToolCatalogMetadata;
  handler: (input: z.infer<S>, ctx: ToolContext) => Promise<unknown>;
}): AnyToolDefinition {
  for (const key of def.additionalAccountInputs ?? []) {
    if (!/^[a-z][a-z0-9_]*$/.test(key) || !Object.hasOwn(def.input.shape, key)) throw new AdportError('INVALID_INPUT', 'Additional account inputs must name declared top-level fields.');
  }
  const openWorldByDefault = !['core', 'mock', 'audit'].includes(def.namespace);
  return {
    ...def,
    catalog: def.catalog ?? classifyTool(def.name, def.namespace),
    annotations: {
      readOnly: def.annotations?.readOnly ?? false,
      // Directory reviewers treat modifying tools, not just deletions, as
      // destructive for host permission prompts. Read tools stay read-only.
      destructive: def.annotations?.destructive ?? !(def.annotations?.readOnly ?? false),
      openWorld: def.annotations?.openWorld ?? openWorldByDefault,
    },
  } as AnyToolDefinition;
}

/** Internal authorization metadata is defined once, alongside the input schema. */
export function additionalAccountIds(tool: Pick<AnyToolDefinition, 'additionalAccountInputs'>, input: Record<string, unknown>): string[] {
  const ids = new Set<string>();
  for (const key of tool.additionalAccountInputs ?? []) {
    const value = input[key];if (value === undefined) continue;
    const values = typeof value === 'string' ? [value] : Array.isArray(value) ? value : undefined;
    if (!values || values.some(id => typeof id !== 'string' || !id.trim() || id.length > 200)) throw new AdportError('INVALID_INPUT', 'Additional account inputs must contain exact account ID strings.');
    for (const id of values) ids.add(id as string);
  }
  if (ids.size > 100) throw new AdportError('INVALID_INPUT', 'Too many additional accounts for one operation.');
  return [...ids].sort();
}

/** Derive a validated continuation without changing the original selection. */
export function nextPageArguments(tool: AnyToolDefinition, args: Record<string, unknown>, result: Record<string, unknown>): Record<string, unknown> | undefined {
  const key = tool.pagination?.cursorInput, cursor = result[tool.pagination?.cursorOutput ?? 'next_cursor'];
  if (!tool.annotations.readOnly || !key || ['account_id', 'project_id', 'pending_operation_id', '__proto__', 'constructor', 'prototype'].includes(key)
    || !Object.hasOwn(tool.input.shape, key) || !((typeof cursor === 'string' && cursor) || (typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0))) return;
  const field = tool.input.shape[key]!;
  let value: unknown = cursor;
  if (!z.safeParse(field, value).success) {
    if (typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor))) return;
    value = Number(cursor);
    if (!z.safeParse(field, value).success) return;
  }
  if (value === args[key]) return;
  const next = { ...args, [key]: value };
  delete next.pending_operation_id;
  return tool.input.safeParse(next).success ? next : undefined;
}

export class ToolRegistry {
  private tools = new Map<string, AnyToolDefinition>();

  register(tools: AnyToolDefinition | AnyToolDefinition[]): void {
    for (const tool of Array.isArray(tools) ? tools : [tools]) {
      if (this.tools.has(tool.name)) {
        throw new Error(`Tool "${tool.name}" is already registered`);
      }
      this.tools.set(tool.name, tool);
    }
  }

  list(): AnyToolDefinition[] {
    return [...this.tools.values()];
  }

  get(name: string): AnyToolDefinition {
    const tool = this.tools.get(name);
    if (!tool) throw new AdportError('UNKNOWN_TOOL', `Unknown tool: ${name}`);
    return tool;
  }

  async call(name: string, rawInput: unknown, ctx: ToolContext): Promise<unknown> {
    const tool = this.get(name);
    const parsed = tool.input.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new AdportError('INVALID_INPUT', `Invalid input for ${name}`, parsed.error.issues);
    }
    await ctx.authorizeToolCall?.(tool, parsed.data as Record<string, unknown>);
    return tool.handler(parsed.data as never, ctx);
  }
}
