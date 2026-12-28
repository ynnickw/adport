import { TOOL_CATEGORY_IDS, type ToolCategory, type ToolProfile, type ToolSelection } from '@adport/core/tool-catalog';
import { CLOUD_PROVIDERS } from '../types';
import { HttpError } from '../http';

// Server-only: HttpError pulls in @adport/core, so keep this out of the
// client-shared tool-selection module.
const PROFILE_RANK: Record<ToolProfile, number> = { reporting: 0, standard: 1, full: 2 };

function parseCsvFilter<T extends string>(raw: string | null, allowed: readonly T[], label: string): T[] | undefined {
  if (raw === null) return undefined;
  const items = raw.split(',').map(item => item.trim()).filter(Boolean);
  for (const item of items) {
    if (!allowed.includes(item as T)) {
      throw new HttpError(`Unknown ${label} in MCP filter: ${item}`, 400);
    }
  }
  return [...new Set(items)] as T[];
}

/** Narrow a granted ToolSelection via MCP query params without ever escalating access. */
export function narrowToolSelectionFromUrl(granted: ToolSelection, url: URL): ToolSelection {
  let base = granted;
  // Directory URLs cannot contain query parameters. Apply the same cap even
  // when a caller supplies additional filters on the directory route.
  if (url.pathname === '/mcp/claude') {
    base = {
      profile: base.profile === 'reporting' ? 'reporting' : 'standard',
      providers: base.providers?.filter(id => id === 'google' || id === 'meta') ?? ['google', 'meta'],
    };
  }
  const rawProfile = url.searchParams.get('profile');
  let requestedProfile: ToolProfile | undefined;
  if (rawProfile !== null) {
    if (!['reporting', 'standard', 'full'].includes(rawProfile)) {
      throw new HttpError(`Unknown profile in MCP filter: ${rawProfile}`, 400);
    }
    requestedProfile = rawProfile as ToolProfile;
  }
  const requestedProviders = parseCsvFilter(url.searchParams.get('providers'), CLOUD_PROVIDERS, 'platform');
  const requestedCategories = parseCsvFilter(url.searchParams.get('categories'), TOOL_CATEGORY_IDS, 'category');
  if (url.searchParams.get('categories') !== null && (!requestedCategories || requestedCategories.length === 0)) {
    throw new HttpError('Specify at least one category in MCP filter.', 400);
  }

  const profile: ToolProfile = requestedProfile && PROFILE_RANK[requestedProfile] < PROFILE_RANK[base.profile]
    ? requestedProfile
    : base.profile;

  const providers = requestedProviders === undefined
    ? base.providers
    : base.providers === null
      ? requestedProviders
      : base.providers.filter(id => requestedProviders.includes(id));

  const baseCats = base.categories && base.categories.length ? base.categories : null;
  let categories: readonly ToolCategory[] | undefined;
  if (requestedCategories === undefined) {
    categories = baseCats ?? undefined;
  } else if (base.profile === 'full' && baseCats === null) {
    categories = requestedCategories;
  } else if (baseCats !== null) {
    const intersected = baseCats.filter(cat => requestedCategories.includes(cat));
    categories = profile === 'full' && intersected.length === 0 ? ['core'] : intersected.length ? intersected : undefined;
  } else {
    // Base is reporting/standard with no specialist categories granted: never escalate.
    categories = undefined;
  }

  // Another profile has tools of its own, so only those of the grant stay. The platforms are already narrowed.
  const limited = profile !== granted.profile && (granted.profile !== 'full' || Boolean(granted.categories?.length));
  return { profile, providers, ...(categories ? { categories } : {}), ...(limited ? { within: { ...granted, providers: null } } : {}) };
}
