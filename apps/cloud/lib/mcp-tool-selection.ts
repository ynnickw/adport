import {
  TOOL_CATEGORIES,
  TOOL_CATEGORY_IDS,
  TOOL_PROVIDERS,
  classifyTool,
  toolInSelection,
  type ToolCategory,
  type ToolProvider,
  type ToolSelection,
} from '@adport/core/tool-catalog';
import { CLOUD_PROVIDERS } from './cloud/types';
import { z } from 'zod';

export const SPECIALIST_CATEGORY_OPTIONS = (
  ['campaigns', 'audiences', 'measurement', 'creatives', 'experiments', 'administration'] as const satisfies readonly ToolCategory[]
).map(id => ({ value: id, label: TOOL_CATEGORIES[id] }));

export const toolSelectionSchema = z.object({
  profile: z.enum(['standard', 'reporting', 'full']),
  providers: z.array(z.enum(CLOUD_PROVIDERS)).max(CLOUD_PROVIDERS.length).transform(values => [...new Set(values)]).nullable(),
  categories: z.array(z.enum(TOOL_CATEGORY_IDS)).max(TOOL_CATEGORY_IDS.length).transform(values => [...new Set(values)]).nullable().optional(),
}).transform(value => {
  const categories = value.categories && value.categories.length ? value.categories : undefined;
  return categories
    ? { profile: value.profile, providers: value.providers, categories }
    : { profile: value.profile, providers: value.providers };
});
export const LEGACY_TOOL_SELECTION: ToolSelection = { profile: 'full', providers: null };
export const TOOL_PROFILE_OPTIONS = [
  { value: 'reporting', label: 'Reporting', details: 'Read-only access to performance reports, accounts, campaigns, and analytics. Add specialist read categories as needed.' },
  { value: 'standard', label: 'Standard', details: 'Includes Reporting plus everyday campaign tools. Propose changes to ads, budgets, keywords, or targeting where supported, and unlock specialist categories individually.' },
  { value: 'full', label: 'Full', details: 'Includes Standard plus all advanced tools where supported, such as Google Ads experiments, conversion imports, and Meta custom audiences. Existing permissions and approval rules still apply.' },
] as const;

export interface ToolCatalogCategoryCounts {
  reportingBase: { read: number; write: number };
  reportingCategory: { read: number; write: number };
  standardBase: { read: number; write: number };
  standardCategory: { read: number; write: number };
  full: { read: number; write: number };
}

export interface ToolCatalogCountGroup {
  providers: readonly ToolProvider[];
  counts: Record<ToolSelection['profile'], { read: number; write: number }>;
  categories?: Partial<Record<ToolCategory, ToolCatalogCategoryCounts>>;
}

function emptyCount() {
  return { read: 0, write: 0 };
}

export function summarizeToolCatalog(tools: ReadonlyArray<Parameters<typeof toolInSelection>[0]>): ToolCatalogCountGroup[] {
  const groups = new Map<string, ToolCatalogCountGroup>();
  for (const tool of tools) {
    if (tool.name === 'recommendation_apply' || !toolInSelection(tool, { profile: 'full', providers: null })) continue;
    const providers = tool.sourceProviders ?? TOOL_PROVIDERS.filter(id => id === tool.namespace);
    const key = [...providers].sort().join(',');
    let group = groups.get(key);
    if (!group) {
      group = {
        providers,
        counts: { standard: emptyCount(), reporting: emptyCount(), full: emptyCount() },
        categories: {},
      };
      groups.set(key, group);
    }
    const mode = tool.annotations.readOnly ? 'read' : 'write';
    for (const profile of ['standard', 'reporting', 'full'] as const) {
      if (toolInSelection(tool, { profile, providers: null })) group.counts[profile][mode]++;
    }
    const cat = (tool.catalog ?? classifyTool(tool.name, tool.namespace)).category;
    const bucket = (group.categories![cat] ??= {
      reportingBase: emptyCount(),
      reportingCategory: emptyCount(),
      standardBase: emptyCount(),
      standardCategory: emptyCount(),
      full: emptyCount(),
    });
    if (toolInSelection(tool, { profile: 'reporting', providers: null })) bucket.reportingBase[mode]++;
    if (toolInSelection(tool, { profile: 'reporting', providers: null, categories: [cat] })) bucket.reportingCategory[mode]++;
    if (toolInSelection(tool, { profile: 'standard', providers: null })) bucket.standardBase[mode]++;
    if (toolInSelection(tool, { profile: 'standard', providers: null, categories: [cat] })) bucket.standardCategory[mode]++;
    bucket.full[mode]++;
  }
  return [...groups.values()];
}

export function catalogToolCount(groups: readonly ToolCatalogCountGroup[], selection: ToolSelection,
  scopes: readonly string[], projectDiscovery = false): number {
  const read = scopes.includes('tools:read'), write = scopes.includes('tools:write');
  const cats = selection.categories && selection.categories.length ? selection.categories : null;
  let count = projectDiscovery && read ? 1 : 0;
  for (const group of groups) {
    if (selection.providers && group.providers.length && !group.providers.some(id => selection.providers?.includes(id))) continue;
    if (!cats || !group.categories) {
      const available = group.counts[selection.profile];
      count += (read ? available.read : 0) + (write ? available.write : 0);
      continue;
    }
    for (const [cat, bucket] of Object.entries(group.categories) as Array<[ToolCategory, ToolCatalogCategoryCounts]>) {
      const selected = cats.includes(cat);
      const available = selection.profile === 'reporting'
        ? (selected ? bucket.reportingCategory : bucket.reportingBase)
        : selection.profile === 'standard'
          ? (selected ? bucket.standardCategory : bucket.standardBase)
          : (cat === 'core' || selected ? bucket.full : emptyCount());
      count += (read ? available.read : 0) + (write ? available.write : 0);
    }
  }
  return count;
}

export function standardToolSelection(current: ToolSelection, connected: readonly ToolProvider[] = []): ToolSelection {
  return { profile: 'standard', providers: current.providers ?? (connected.length ? connected : null) };
}

export function toolSelectionFromForm(form: FormData): ToolSelection {
  const categories = form.getAll('tool_categories').filter((value): value is string => typeof value === 'string' && value.length > 0);
  return toolSelectionSchema.parse({
    profile: form.get('tool_profile') ?? 'standard',
    providers: form.get('tool_platform_mode') === 'all' ? null : form.getAll('tool_providers'),
    ...(categories.length ? { categories } : {}),
  });
}
