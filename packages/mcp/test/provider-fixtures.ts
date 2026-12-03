import { AppleAdsClient, AppleAdsProvider, appleTools } from '@adport/provider-apple';
import { GoogleAdsProvider, GoogleAdsRestClient, googleTools } from '@adport/provider-google';
import { MetaAdsProvider, MetaGraphClient, metaTools } from '@adport/provider-meta';
import { MicrosoftAdsClient, MicrosoftAdsProvider, microsoftTools } from '@adport/provider-microsoft';
import { TikTokAdsProvider, TikTokClient, tiktokTools } from '@adport/provider-tiktok';
import { RedditAdsClient, RedditAdsProvider, redditTools } from '@adport/provider-reddit';
import { SnapchatAdsClient, SnapchatAdsProvider, snapchatTools } from '@adport/provider-snapchat';
import { SpotifyAdsClient, SpotifyAdsProvider, spotifyTools } from '@adport/provider-spotify';
import { PinterestAdsClient, PinterestAdsProvider, pinterestTools } from '@adport/provider-pinterest';
import { LinkedInAdsClient, LinkedInAdsProvider, linkedinTools } from '@adport/provider-linkedin';
import { XAdsClient, XAdsProvider, xTools } from '@adport/provider-x';
import { OpenAIAdsClient, OpenAIAdsProvider, openaiTools } from '@adport/provider-openai';
import { GravityClient, GravityProvider, gravityTools } from '@adport/provider-gravity';
import { AmazonAdsClient, AmazonAdsProvider, amazonTools } from '@adport/provider-amazon';
import { EbayClient, EbayProvider, ebayTools } from '@adport/provider-ebay';
import { UnityClient, UnityProvider, unityTools } from '@adport/provider-unity';
import { MatomoClient, MatomoProvider } from '@adport/provider-matomo';
import { PostHogClient, PostHogProvider } from '@adport/provider-posthog';
import { PlausibleClient, PlausibleProvider } from '@adport/provider-plausible';

export function providerModules() {
  const google = new GoogleAdsProvider(new GoogleAdsRestClient({
    developerToken: 'x', clientId: 'x', clientSecret: 'x', refreshToken: 'x',
  }));
  const meta = new MetaAdsProvider(new MetaGraphClient({ accessToken: 'x' }));
  const tiktok = new TikTokAdsProvider(new TikTokClient({ accessToken: 'x' }), { appId: 'x', secret: 'x' });
  const apple = new AppleAdsProvider(new AppleAdsClient({
    clientId: 'x', teamId: 'x', keyId: 'x', privateKeyPem: 'x',
  }));
  const microsoft = new MicrosoftAdsProvider(new MicrosoftAdsClient({
    developerToken: 'x', clientId: 'x', refreshToken: 'x',
  }));
  const reddit = new RedditAdsProvider(new RedditAdsClient({
    clientId: 'x', clientSecret: 'x', refreshToken: 'x', userAgent: 'desktop:adport:test (by /u/test)',
  }));
  const snapchat = new SnapchatAdsProvider(new SnapchatAdsClient({ clientId: 'x', clientSecret: 'x', refreshToken: 'x' }));
  const spotify = new SpotifyAdsProvider(new SpotifyAdsClient({ clientId: 'x', clientSecret: 'x', refreshToken: 'x' }));
  const pinterest = new PinterestAdsProvider(new PinterestAdsClient({ clientId: 'x', clientSecret: 'x', refreshToken: 'x' }));
  const linkedin = new LinkedInAdsProvider(new LinkedInAdsClient({ accessToken: 'x' }));
  const x = new XAdsProvider(new XAdsClient({ consumerKey: 'x', consumerSecret: 'x', accessToken: 'x', accessTokenSecret: 'x' }));
  const openai = new OpenAIAdsProvider(new OpenAIAdsClient({ apiKey: 'x' }));
  const gravity = new GravityProvider(new GravityClient({ apiKey: 'x' }));
  const amazon = new AmazonAdsProvider(new AmazonAdsClient({ clientId: 'x', clientSecret: 'x', refreshToken: 'x' }));
  const ebay = new EbayProvider(new EbayClient({ clientId: 'x', clientSecret: 'x', refreshToken: 'x' }));
  const unity = new UnityProvider(new UnityClient({ keyId: 'x', secretKey: 'x', organizationId: '1234567890' }));
  const matomo = new MatomoProvider(new MatomoClient({ url: 'https://example.matomo.cloud', tokenAuth: 'x' }));
  const posthog = new PostHogProvider(new PostHogClient({ host: 'eu', personalApiKey: 'x', projectIds: ['1'] }));
  const plausible = new PlausibleProvider(new PlausibleClient({ apiKey: 'x' }));

  return [
      { provider: google, tools: googleTools(google) },
      { provider: meta, tools: metaTools(meta) },
      { provider: tiktok, tools: tiktokTools(tiktok) },
      { provider: apple, tools: appleTools(apple) },
      { provider: microsoft, tools: microsoftTools(microsoft) },
      { provider: reddit, tools: redditTools(reddit) },
      { provider: snapchat, tools: snapchatTools(snapchat) },
      { provider: spotify, tools: spotifyTools(spotify) },
      { provider: pinterest, tools: pinterestTools(pinterest) },
      { provider: linkedin, tools: linkedinTools(linkedin) },
      { provider: x, tools: xTools(x) },
      { provider: openai, tools: openaiTools(openai) },
      { provider: gravity, tools: gravityTools(gravity) },
      { provider: amazon, tools: amazonTools(amazon) },
      { provider: ebay, tools: ebayTools(ebay) },
      { provider: unity, tools: unityTools(unity) },
      { provider: matomo, tools: [] },
      { provider: posthog, tools: [] },
      { provider: plausible, tools: [] },
  ];
}
