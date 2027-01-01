import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { TOOL_CATEGORIES, TOOL_CATEGORY_IDS, TOOL_PROVIDERS, type ToolCatalogMetadata, type ToolCategory, type ToolProvider } from '@adport/core';

const DYNAMIC_TOOLSET_NAMESPACES = ['core', 'audit', 'campaigns', 'audiences', 'analytics', ...TOOL_PROVIDERS] as const;
type DynamicToolsetNamespace = (typeof DYNAMIC_TOOLSET_NAMESPACES)[number];

export const DYNAMIC_BOOT_TOOLS = new Set([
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

export interface DynamicToolHandle {
  enabled: boolean;
  enable(): void;
  disable(): void;
}

export interface DynamicToolEntry {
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

export function registerDynamicToolsetControls(server: McpServer, entries: readonly DynamicToolEntry[]): void {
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

  const resolveTargets = (input: z.infer<typeof toolsetInput>) => {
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
    return targetSet;
  };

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
    const targetSet = resolveTargets(input);
    if (!(targetSet instanceof Set)) return targetSet;
    const matched = [...targetSet];
    const newlyEnabled: string[] = [];
    for (const entry of matched) {
      if (!entry.handle.enabled) {
        entry.handle.enable();
        newlyEnabled.push(entry.name);
      }
    }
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
    const targetSet = resolveTargets(input);
    if (!(targetSet instanceof Set)) return targetSet;
    const disabled: string[] = [];
    for (const entry of targetSet) {
      if (!entry.isBoot && entry.handle.enabled) {
        entry.handle.disable();
        disabled.push(entry.name);
      }
    }
    const payload = {
      disabled_tools: disabled,
      disabled_count: disabled.length,
      active_tools: activeCount(),
    };
    return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }], structuredContent: payload };
  });
}
