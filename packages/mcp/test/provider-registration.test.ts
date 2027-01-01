import { CAMPAIGN_PROVIDERS, type ProviderCapabilities, PROVIDER_MANIFEST, TOOL_PROVIDERS } from '@adport/core';
import { AnalyticsClient, Ga4Provider, SearchConsoleProvider } from '@adport/provider-analytics';
import { GtmClient, GtmProvider } from '@adport/provider-gtm';
import { providerModules } from './provider-fixtures.js';
import { expect, it } from 'vitest';
import { providerFactories } from '../src/providers.js';

it('registers a distinct local factory for every provider in the catalog', () => {
  expect(Object.keys(providerFactories).sort()).toEqual([...TOOL_PROVIDERS].sort());
  expect(new Set(Object.values(providerFactories)).size).toBe(TOOL_PROVIDERS.length);
});

it('matches runtime capabilities and shared campaign mappings for every provider', () => {
  const credentials = { clientId: 'x', clientSecret: 'x', refreshToken: 'x' };
  const analytics = new AnalyticsClient(credentials);
  const providers = [
    ...providerModules().map(module => module.provider),
    new Ga4Provider(analytics), new SearchConsoleProvider(analytics), new GtmProvider(new GtmClient(credentials)),
  ];
  expect(providers.map(p => p.id).sort()).toEqual([...TOOL_PROVIDERS].sort());
  for (const entry of PROVIDER_MANIFEST) {
    const capabilities: ProviderCapabilities = providers.find(p => p.id === entry.id)!.capabilities();
    expect(capabilities.serverDryRun, entry.id).toBe(entry.serverDryRun);
    expect(capabilities.reporting !== false, entry.id).toBe(entry.reporting);
  }
  expect([...CAMPAIGN_PROVIDERS].sort()).toEqual(PROVIDER_MANIFEST.filter(p => p.reporting).map(p => p.id).sort());
});
