const analytics = [
  ['ga4', 'Google Analytics 4'],
  ['matomo', 'Matomo'],
  ['posthog', 'PostHog'],
] as const;

const providers = [
  ...analytics,
  ['gsc', 'Google Search Console'],
  ['gtm', 'Google Tag Manager'],
  ['google', 'Google Ads'],
  ['meta', 'Meta Ads'],
  ['tiktok', 'TikTok Ads'],
  ['apple', 'Apple Ads'],
  ['microsoft', 'Microsoft Advertising'],
  ['reddit', 'Reddit Ads'],
  ['snapchat', 'Snapchat Ads'],
  ['spotify', 'Spotify Ads'],
  ['pinterest', 'Pinterest Ads'],
  ['linkedin', 'LinkedIn Ads'],
  ['x', 'X Ads'],
  ['openai', 'OpenAI Ads'],
  ['gravity', 'Gravity'],
  ['ebay', 'eBay Ads'],
] as const;

// Keep the exact readonly tuple types exposed by the public catalog.
function ids<T extends readonly (readonly [string, string])[]>(entries: T) {
  return entries.map(([id]) => id) as { [K in keyof T]: T[K][0] };
}

export const ANALYTICS_PROVIDERS = ids(analytics);
export const TOOL_PROVIDERS = ids(providers);
export type ToolProvider = (typeof TOOL_PROVIDERS)[number];
export const PROVIDER_LABELS = Object.fromEntries(providers) as Record<ToolProvider, string>;

export function isAnalyticsProvider(id: string): id is typeof ANALYTICS_PROVIDERS[number] {
  return ANALYTICS_PROVIDERS.some(provider => provider === id);
}
/** Website analytics, organic search and tag management share project resource settings. */
export function isTrackingSource(id: string): boolean {
  return isAnalyticsProvider(id) || id === 'gsc' || id === 'gtm';
}
