import {
  AdportError, CredentialStore, createContext, selectRuntimeCatalog, TOOL_CATEGORY_IDS, TOOL_PROVIDERS,
  type AdportRuntime, type ProviderModule, type ToolProfile, type ToolSelection,
} from '@adport/core';
import { providerFactories } from './providers.js';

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
  for (const [id, factory] of Object.entries(providerFactories)) {
    const module = await factory(store);
    if (!module) continue;
    if (module.provider.id !== id) throw new Error(`Expected provider ${id}, received ${module.provider.id}`);
    modules.push(module);
  }
  const runtime = await createContext({ providerModules: modules });
  return selectRuntimeCatalog(runtime, options.catalog ?? { profile: 'full', providers: null }, options.includeRawTools ?? false);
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
  return items.length > 0 ? [...new Set(items)] as T[] : null;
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
