# X Ads

Track X Ads spend, impressions and link clicks, and prepare campaigns, posts, audiences and targeting from your assistant. You approve every change before it reaches your account.

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Ad platforms** in your project and choose X Ads.
2. **Sign in to X** with a user who has access to the ad account.
3. **Choose the accounts** your assistant may use, then save.

Which platforms are available depends on each platform's approval of Adport. X gave Adport's cloud app Standard Ads API access on August 31, 2026.

### Command line

You need your own X developer app that is approved for the **Ads API**. General X API access is not enough.

1. **Apply for Ads API access** with [X's application guide](https://docs.x.com/x-ads-api/getting-started/step-by-step-guide).
2. **Generate new user access tokens** after the approval. X asks for this.
3. **Set the four credentials** in your environment: `X_CONSUMER_KEY`, `X_CONSUMER_SECRET`, `X_ACCESS_TOKEN` and `X_ACCESS_TOKEN_SECRET`. Do not put them in command arguments, chat or your repository.
4. **Connect:**

   ```sh
   adport connect x
   ```

Adport replaces an older connection only after it has found your accounts. `adport disconnect x` removes the credentials from your machine only.

> [!NOTE]
> A bearer token does not work. The Ads API needs all four credentials.

<!-- /tabs -->

## Try it

```prompt
Compare X Ads spend, impressions and link clicks by campaign for the last seven days.
```

```prompt
List the line items and funding sources in my X Ads account. Show which ones are paused.
```

```prompt
Preview a 10% lower daily budget for the X campaign I name. Keep the total budget and do not apply it yet.
```

## What you can do

X calls an ad group a line item.

| Area | Read | Change after approval |
| --- | --- | --- |
| [Campaigns and line items](x-campaigns.md) | Settings, budgets, bids, funding sources | New paused campaigns and line items, status, budget, bids |
| [Targeting](x-campaigns.md#change-targeting) | Options and current targeting | Add or remove criteria |
| [Draft posts, cards and media](x-creatives.md) | Drafts, cards, media library | Drafts, cards, uploads |
| [Posts](x-posts.md), [scheduled posts](x-scheduled-posts.md) and [reposts](x-reposts.md) | Posts and the ads that use them | Publish, schedule and promote |
| [Profile ads](x-promoted-accounts.md) | Promoted profiles | Add or remove |
| [Direct-media ads](x-direct-media.md), [Account Media](x-account-media.md) and [preroll buttons](x-preroll-ctas.md) | Media ads, usage, buttons | Ads, media deletion, buttons |
| [Audiences](x-audiences.md) | Audiences and where they are used | Audiences and their members |
| [Conversion measurement](x-measurement.md) | Tags and conversion data | Impression and click trackers |

## Reporting

You can report on the account, campaigns, line items (ad groups) and ads.

| Metric | What it means |
| --- | --- |
| Spend | What X charged, in the currency of the campaign or funding source |
| Clicks | Link and Website Card clicks only. X's own `clicks` also counts likes and other engagement |
| CTR, CPC and CPM | Calculated with link clicks, impressions and spend |
| Conversions, conversion value, CPA and ROAS | Not available in reports |

- **Conversions:** a report that only asks for these metrics fails with an explanation. Adport never shows them as zero. X's own conversion data is available [separately](x-measurement.md#read-conversion-data).
- **Placements:** reports add up all placements on X.
- **Dates:** days follow the ad account's time zone, and the start and end date are both included.
- **Time zone changes:** Adport rejects dates before the account changed its time zone, because the old one is unknown. It also rejects time zones whose midnight is not on a full UTC hour.
- **Mixed currencies:** an account total is rejected if its campaigns use different currencies.
- **Long periods:** more than seven days takes longer, because X prepares the data in parts of up to 30 days.

The performance audit only suggests a pause for spend without conversions if X reported zero conversions. It needs a reported ROAS before it calls a campaign unprofitable. Missing data is not enough for either.

## Limits to know

- **Approval and account checks:** X decides whether an account, goal or ad is eligible. X has no test mode for these changes, so it can still reject one that passed the preview.
- **Ads start active:** X creates ads inside a line item as active. Under the default `paused_creation` rule, the line item must be paused first. A paused campaign alone is not enough.
- **Fees:** X's public onboarding pages do not confirm a price for Ads API access. Ask Ads Support about fees and minimum spend, and do not assume that general X API prices apply.

## Technical details

<!-- accordion -->

### How report data is read

| Topic | Rule |
| --- | --- |
| Levels | Campaign is `CAMPAIGN`, ad group is `LINE_ITEM`, promoted post is `PROMOTED_TWEET` |
| Account reports | Added up from campaigns, because X's `ACCOUNT` data has no billing metrics |
| Ad reports | Include promoted posts, promoted accounts and media ads. IDs carry their type to avoid mix-ups |
| Placements | `ALL_ON_TWITTER`, `SPOTLIGHT` and `TREND` are requested separately and added |
| Spend | `billed_charge_local_micro`, in millionths of the currency |
| Link clicks | `url_clicks` |
| Empty values | A value X sends as null counts as zero, as X documents. A missing field stays unknown |

Duplicate or missing rows, unexpected segments and a changed scope make Adport reject the report.

### Long reports

- X accepts up to 7 days directly. Longer or older periods run as jobs of at most 30 days.
- One request covers at most 20 campaigns, line items or ads.
- A download can have at most 20 MiB and is only accepted from X's documented address.
- If a job takes too long, ask for the same report again. Adport continues the job as long as the same process is running.

### Credentials and requests

Command line credentials are stored with mode 0600 and do not go through Adport Cloud. Requests use Ads API v12 and OAuth 1.0a with HMAC-SHA1, stop after 30 seconds and do not follow redirects. A change is never sent twice automatically.

If you run your own Adport installation, you need your own approved app and a sign-in flow for several users. See [hosted onboarding](cloud-onboarding.md#x).

### What was tested

The X integration is tested with example data that follows X's documentation. Approval of the app does not prove that each operation works live.

Live checks covered campaign and line item lists, targeting options, media library reads and the life of one text draft. Changes to line items and targeting are not confirmed live. The available test account is rejected by X. Each guide lists the details.

### X references

Reviewed on 2026-08-31, with line items and creatives updated on 2026-11-03.

- [Campaign management](https://docs.x.com/x-ads-api/campaign-management/reference) ([source](https://github.com/xdevplatform/docs/blob/main/x-ads-api/campaign-management/reference.mdx))
- [Analytics and FAQ](https://docs.x.com/x-ads-api/analytics) ([source](https://github.com/xdevplatform/docs/blob/main/x-ads-api/analytics.mdx))
- [Authenticated requests](https://docs.x.com/x-ads-api/fundamentals/making-authenticated-requests), [signatures](https://docs.x.com/fundamentals/authentication/oauth-1-0a/creating-a-signature) and the [OAuth 1.0 specification](https://oauth.net/core/1.0/)
- [API versions](https://docs.x.com/x-ads-api/fundamentals/versioning)
- [X's own MCP reference](https://github.com/xdevplatform/docs/blob/4e8f626258b26f97826490989f3136fe096a8252/x-ads-api/mcp/reference.mdx). Adport does not cover every route in it.

<!-- /accordion -->
