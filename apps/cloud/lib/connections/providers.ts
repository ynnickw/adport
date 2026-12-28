import { isTrackingSource, PROVIDER_LABELS } from '@adport/core/tool-catalog';
import type { CloudProvider } from '../types';

export { PROVIDER_LABELS };

export type ProviderCategory = 'advertising' | 'analytics';

export function providerCategory(provider: string): ProviderCategory {
  return isTrackingSource(provider) ? 'analytics' : 'advertising';
}

export function usesAdAccountSlot(provider: string): boolean {
  return providerCategory(provider) === 'advertising';
}

export function providerResourceName(provider: string, count = 2): string {
  const noun = provider === 'ga4' ? ['property', 'properties'] : provider === 'posthog' ? ['project', 'projects'] : (provider === 'gsc' || provider === 'matomo') ? ['site', 'sites'] : provider === 'gtm' ? ['container', 'containers'] : ['account', 'accounts'];
  return noun[count === 1 ? 0 : 1]!;
}

export function providerAccountsPath(provider: string): string {
  const query = '?select_provider=' + encodeURIComponent(provider);
  return usesAdAccountSlot(provider) ? '/dashboard/accounts' + query : '/dashboard/analytics' + query + '#account-access';
}

export function providerConnectionsPath(provider: string): string {
  return `${usesAdAccountSlot(provider) ? '/dashboard/connections' : '/dashboard/analytics'}#platform-${encodeURIComponent(provider)}`;
}

/** False for Adport's own records, such as project files, alerts and changes that span several platforms. */
export function isAdPlatform(name: string): boolean {
  return Object.hasOwn(PROVIDER_LABELS, name) && usesAdAccountSlot(name);
}

/** Changes also happen in Adport itself, such as in project rules, files and alerts. */
export function providerLabel(name: string): string {
  return (PROVIDER_LABELS as Record<string, string>)[name] ?? (name === 'multiple' ? 'Several platforms' : 'Adport');
}

const searchAliases: Partial<Record<CloudProvider, string>> = {
  meta: 'facebook instagram', microsoft: 'bing', x: 'twitter', ga4: 'ga4',
  gsc: 'gsc', gtm: 'gtm', apple: 'asa apple search ads', openai: 'chatgpt',
};

export function matchesProvider(id: CloudProvider, query: string) {
  const terms = [providerLabel(id), id, searchAliases[id] ?? ''].join(' ').toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(word => terms.includes(word));
}
