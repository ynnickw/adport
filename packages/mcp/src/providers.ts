import type { CredentialStore, ProviderModule, ToolProvider } from '@adport/core';
import { createGa4Module, createGscModule } from '@adport/provider-analytics';
import { createGtmModule } from '@adport/provider-gtm';
import { createGoogleModule } from '@adport/provider-google';
import { createMetaModule } from '@adport/provider-meta';
import { createTikTokModule } from '@adport/provider-tiktok';
import { createAppleModule } from '@adport/provider-apple';
import { createMicrosoftModule } from '@adport/provider-microsoft';
import { createRedditModule } from '@adport/provider-reddit';
import { createSnapchatModule } from '@adport/provider-snapchat';
import { createSpotifyModule } from '@adport/provider-spotify';
import { createPinterestModule } from '@adport/provider-pinterest';
import { createLinkedInModule } from '@adport/provider-linkedin';
import { createXModule } from '@adport/provider-x';
import { createOpenAIModule } from '@adport/provider-openai';
import { createGravityModule } from '@adport/provider-gravity';
import { createEbayModule } from '@adport/provider-ebay';
import { createMatomoModule } from '@adport/provider-matomo';
import { createPostHogModule } from '@adport/provider-posthog';

type Factory = (store: CredentialStore) => Promise<ProviderModule | undefined>;

// Preserve discovery order for accounts with more than one connected platform.
export const providerFactories = {
  ga4: createGa4Module,
  gsc: createGscModule,
  gtm: createGtmModule,
  google: createGoogleModule,
  meta: createMetaModule,
  tiktok: createTikTokModule,
  apple: createAppleModule,
  microsoft: createMicrosoftModule,
  reddit: createRedditModule,
  snapchat: createSnapchatModule,
  spotify: createSpotifyModule,
  pinterest: createPinterestModule,
  linkedin: createLinkedInModule,
  x: createXModule,
  openai: createOpenAIModule,
  matomo: createMatomoModule,
  posthog: createPostHogModule,
  gravity: createGravityModule,
  ebay: createEbayModule,
} satisfies Record<ToolProvider, Factory>;
