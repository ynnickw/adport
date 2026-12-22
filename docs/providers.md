# Connect an ad platform

Choose a platform to see how to connect it, what an assistant can read and change there, and how its numbers are reported.

## Two ways to connect

| | Adport Cloud | Command line |
| --- | --- | --- |
| How you connect | Sign in to the platform in your browser | `adport connect` with your own credentials |
| Developer app | Not needed where the platform offers sign-in | Your own app or API user |
| Where credentials are | Encrypted in Adport Cloud | On your machine |

Which platforms are available in Adport Cloud depends on each platform's approval of Adport.

## What the command line needs

| Platform | Credentials |
| --- | --- |
| [Google Ads](providers/google-ads.md), [Meta Ads](providers/meta-ads.md), [TikTok Ads](providers/tiktok-ads.md), [Apple Ads](providers/apple-ads.md), [Microsoft Ads](providers/microsoft-ads.md), [Reddit Ads](providers/reddit-ads.md) | Your own app or API user |
| [Snapchat](providers/snapchat.md), [Spotify](providers/spotify.md), [Pinterest](providers/pinterest.md), [LinkedIn](providers/linkedin.md), [X Ads](providers/x.md) | Your own app |
| [OpenAI Ads](providers/openai.md), [Gravity](providers/gravity.md) | Advertiser API key |
| [eBay Ads](providers/ebay.md) | Seller OAuth |
| [GA4 and Search Console](providers/google-analytics.md), [Tag Manager](providers/google-tag-manager.md) | Your own Google OAuth client |
| [Matomo](providers/matomo.md), [PostHog](providers/posthog.md) | A read-only token or API key |

### Check a connection

```sh
adport doctor
adport accounts
adport report --provider google
```

### Remove a connection

```sh
adport disconnect google
```

This deletes the credentials on your machine. The token stays valid at the platform until you revoke it there.

> [!IMPORTANT]
> The command line stores credentials in `~/.config/adport/credentials.json`, readable only by your user. Do not paste them into issues, commit them to Git or put them in your shell history.

If you run Adport from a source checkout, run `pnpm build` and replace `adport` with `node packages/cli/dist/index.js`.

## Next steps

<!-- cards -->
- [Report metrics](reporting-semantics.md): Compare numbers from different platforms correctly.
- [Approve changes](approving-changes.md): See what is checked before an ad changes.
- [Native API tools](native-api-tools.md): Reach platform features without a dedicated tool.
- [Set up platform sign-in](providers/cloud-onboarding.md): Configure the platforms for your own hosted installation.
<!-- /cards -->
