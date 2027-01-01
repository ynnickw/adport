interface Registration {
  id: string;
  label: string;
  auth: 'oauth2' | 'oauth1' | 'token' | 'signed-key' | 'api-key';
  reporting: boolean;
  serverDryRun: boolean;
}

const analytics = [
  { id: 'ga4', label: 'Google Analytics 4', auth: 'oauth2', reporting: false, serverDryRun: false },
  { id: 'matomo', label: 'Matomo', auth: 'token', reporting: false, serverDryRun: false },
  { id: 'posthog', label: 'PostHog', auth: 'api-key', reporting: false, serverDryRun: false },
] as const satisfies readonly Registration[];

export const PROVIDER_MANIFEST = [
  ...analytics,
  { id: 'gsc', label: 'Google Search Console', auth: 'oauth2', reporting: false, serverDryRun: false },
  { id: 'gtm', label: 'Google Tag Manager', auth: 'oauth2', reporting: false, serverDryRun: false },
  { id: 'google', label: 'Google Ads', auth: 'oauth2', reporting: true, serverDryRun: true },
  { id: 'meta', label: 'Meta Ads', auth: 'token', reporting: true, serverDryRun: true },
  { id: 'tiktok', label: 'TikTok Ads', auth: 'token', reporting: true, serverDryRun: false },
  { id: 'apple', label: 'Apple Ads', auth: 'signed-key', reporting: true, serverDryRun: false },
  { id: 'microsoft', label: 'Microsoft Advertising', auth: 'oauth2', reporting: true, serverDryRun: false },
  { id: 'reddit', label: 'Reddit Ads', auth: 'oauth2', reporting: true, serverDryRun: false },
  { id: 'snapchat', label: 'Snapchat Ads', auth: 'oauth2', reporting: true, serverDryRun: false },
  { id: 'spotify', label: 'Spotify Ads', auth: 'oauth2', reporting: true, serverDryRun: false },
  { id: 'pinterest', label: 'Pinterest Ads', auth: 'oauth2', reporting: true, serverDryRun: false },
  { id: 'linkedin', label: 'LinkedIn Ads', auth: 'token', reporting: true, serverDryRun: false },
  { id: 'x', label: 'X Ads', auth: 'oauth1', reporting: true, serverDryRun: false },
  { id: 'openai', label: 'OpenAI Ads', auth: 'api-key', reporting: true, serverDryRun: false },
  { id: 'gravity', label: 'Gravity', auth: 'api-key', reporting: true, serverDryRun: false },
  { id: 'ebay', label: 'eBay Ads', auth: 'oauth2', reporting: true, serverDryRun: false },
] as const satisfies readonly Registration[];

// Keep the exact readonly tuple types exposed by the public catalog.
function ids<T extends readonly Registration[]>(entries: T) {
  return entries.map(({ id }) => id) as { [K in keyof T]: T[K]['id'] };
}

export const ANALYTICS_PROVIDERS = ids(analytics);
export const TOOL_PROVIDERS = ids(PROVIDER_MANIFEST);
export type ToolProvider = (typeof TOOL_PROVIDERS)[number];
export const PROVIDER_LABELS = Object.fromEntries(PROVIDER_MANIFEST.map(({ id, label }) => [id, label])) as Record<ToolProvider, string>;

export function isAnalyticsProvider(id: string): id is typeof ANALYTICS_PROVIDERS[number] {
  return ANALYTICS_PROVIDERS.some(provider => provider === id);
}
/** Website analytics, organic search and tag management share project resource settings. */
export function isTrackingSource(id: string): boolean {
  return isAnalyticsProvider(id) || id === 'gsc' || id === 'gtm';
}
