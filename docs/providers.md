# Connect an ad platform

Choose a platform to see how to connect it, what an assistant can read and change there, and how its numbers are reported.

## Two ways to connect

| | Adport Cloud | Command line |
| --- | --- | --- |
| How you connect | Sign in to the platform in your browser | `adport connect` with your own credentials |
| Developer app | Not needed where the platform offers sign-in | Your own app or API user |
| Where credentials are | Encrypted in Adport Cloud | On your machine |

Which platforms are available in Adport Cloud depends on each platform's approval of Adport.

## Check a specific action

Ask your assistant to run `capabilities_list` with a provider and a query, such as `spotify` and `budget`. Look for the matching tool, its access requirements and any blockers. This lookup does not change permissions.

| Task | Implemented coverage | How to verify |
| --- | --- | --- |
| List campaigns or change their status | All 14 ad platforms | Try a read first. Status changes require separate write access. |
| Change a campaign budget | 13 ad platforms | [Spotify](providers/spotify.md) uses ad set budgets. Check the budget type and entity before previewing. |
| Ask the platform to validate a preview | Selected Google and Meta operations | Inspect `serverValidated` on that preview. A local policy check cannot guarantee platform acceptance. |

The table describes the implemented tools. Automated tests use sample responses. For a live connection, verify the account with a read. A successful read only confirms that operation. Check [who can apply changes](approving-changes.md) before granting write access.

## What the command line needs

| Platform | Credentials |
| --- | --- |
| [Google Ads](providers/google-ads.md), [Meta Ads](providers/meta-ads.md), [TikTok Ads](providers/tiktok-ads.md), [Apple Ads](providers/apple-ads.md), [Microsoft Ads](providers/microsoft-ads.md), [Reddit Ads](providers/reddit-ads.md) | Your own app or API user |
| [Snapchat](providers/snapchat.md), [Spotify](providers/spotify.md), [Pinterest](providers/pinterest.md), [LinkedIn](providers/linkedin.md), [X Ads](providers/x.md) | Your own app |
| [OpenAI Ads](providers/openai.md), [Gravity](providers/gravity.md) | Advertiser API key |
| [eBay Ads](providers/ebay.md) | Seller OAuth |
| [GA4 and Search Console](providers/google-analytics.md), [Tag Manager](providers/google-tag-manager.md) | Your own Google OAuth client |
| [Matomo](providers/matomo.md), [PostHog](providers/posthog.md) | A read-only token or API key |

If the setup offers to reuse the stored or environment client ID, press Enter to use the one from your environment variables, or else the stored one. Adport never uses the stored secret with a different client ID.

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

This deletes the credentials on your machine, including a conversions key that Adport stored for OpenAI or Spotify. Tokens and keys stay valid at the platform until you revoke them there.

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
