import type { ToolProvider } from '@adport/core';
import type { ProgramIO } from './program.js';

export interface ConnectScopes {
  dataManager?: boolean;
  conversions?: boolean;
  pinManagement?: boolean;
  secretPins?: boolean;
  catalogManagement?: boolean;
}

/** One wizard per provider, loaded only when it is chosen. */
export const connectors: Record<ToolProvider, (input: ConnectScopes & { openBrowser: boolean; io: ProgramIO }) => Promise<void>> = {
  ga4: async (input) => (await import('./connect/analytics.js')).connectAnalytics('ga4', input),
  gsc: async (input) => (await import('./connect/analytics.js')).connectAnalytics('gsc', input),
  gtm: async (input) => (await import('./connect/gtm.js')).connectGtm(input),
  google: async (input) => (await import('./connect/google.js')).connectGoogle(input),
  meta: async (input) => (await import('./connect/meta.js')).connectMeta(input),
  tiktok: async (input) => (await import('./connect/tiktok.js')).connectTikTok(input),
  apple: async (input) => (await import('./connect/apple.js')).connectApple(input),
  microsoft: async (input) => (await import('./connect/microsoft.js')).connectMicrosoft(input),
  reddit: async (input) => (await import('./connect/reddit.js')).connectReddit(input),
  snapchat: async (input) => (await import('./connect/snapchat.js')).connectSnapchat(input),
  spotify: async (input) => (await import('./connect/spotify.js')).connectSpotify(input),
  pinterest: async (input) => (await import('./connect/pinterest.js')).connectPinterest(input),
  linkedin: async (input) => (await import('./connect/linkedin.js')).connectLinkedIn(input),
  x: async (input) => (await import('./connect/x.js')).connectX(input),
  openai: async (input) => (await import('./connect/openai.js')).connectOpenAI(input),
  gravity: async (input) => (await import('./connect/gravity.js')).connectGravity(input),
  ebay: async (input) => (await import('./connect/ebay.js')).connectEbay(input),
  matomo: async (input) => (await import('./connect/matomo.js')).connectMatomo(input),
  posthog: async (input) => (await import('./connect/posthog.js')).connectPostHog(input),
};
