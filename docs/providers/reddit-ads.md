# Reddit Ads

Compare Reddit campaigns, review shared budgets and prepare new ads from your assistant. [Who can apply a preview?](../approving-changes.md)

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Ad platforms** in your project and choose Reddit Ads.
2. **Sign in with Reddit.** Use a login that can open the ad account.
3. **Choose the accounts** your assistant may use, then save.

Two features need an extra permission. To work with product catalogs, see [catalog access](reddit-catalogs.md#give-access-to-a-catalog). To send conversions, see [conversion events](reddit-audiences.md#send-conversion-events).

### Command line

You need your own Reddit developer app.

1. **Create a web app** at [reddit.com/prefs/apps](https://www.reddit.com/prefs/apps). Use the Reddit login that can open your Ads business.
2. **Add a redirect address,** for example `http://localhost:53682`. It must be exactly the same in the next step.
3. **Connect.** Enter the app ID, the app secret, the redirect address and a User-Agent:

   ```sh
   adport connect reddit
   ```

4. **Approve the permissions** `adsread`, `adsedit` and `adsdatadeletion`.
5. **Check the connection:**

   ```sh
   adport accounts --provider reddit
   adport report --provider reddit
   ```

> [!NOTE]
> Reddit requires a truthful User-Agent that identifies your app on every request, such as `desktop:dev.adport.local:v0.4.0 (by /u/yourname)`.

<!-- /tabs -->

## Try it

```prompt
Compare Reddit Ads campaign spend and clicks for this week and last week.
```

```prompt
List Reddit campaigns with shared budgets. Show the status I set and the status Reddit reports.
```

```prompt
Preview changing the shared budget of the Reddit campaign I name. Explain the current value first.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| [Campaigns, ad groups and ads](reddit-campaign-setup.md) | Status, budgets, bids, targeting | New paused items, status, budget, bids, targeting |
| [Posts and media](reddit-campaign-setup.md#add-images-and-videos) | Posts, images, videos | Uploads, new posts, copies of a post |
| [Audiences](reddit-audiences.md) | Custom and saved audiences | Customer lists, retargeting, saved audiences |
| [Conversions](reddit-audiences.md#send-conversion-events) | Pixels and their last activity | Conversion events, with an extra permission |
| [Catalogs](reddit-catalogs.md) | Settings, [products and sets](reddit-catalog-content.md), [feeds](reddit-catalog-feeds.md) | The same |
| [Change history](reddit-change-history.md) | Who changed what and when, also outside Adport | |

This connection is for advertising. It does not post comments, read communities or manage an organic Reddit account.

## Before you rely on it

- **Reading and editing are separate.** Reddit can require its own approval before an app may create, edit or delete. A working sign-in does not guarantee that.
- **Shared campaign budgets** (Reddit calls this CBO) need a Pixel, `conversion_pixel_id`. You cannot switch a campaign between daily and lifetime budgets later.
- **Active is not always running.** Reddit reports the status you set and the effective status. Compare both.
- **If a tool is missing,** choose **Full** under **Tool access**. New connections start with a smaller set. See [connect an assistant](../connect-an-assistant.md#if-the-connection-fails).
- **Days follow the ad account's time zone.** Reddit reads reports by the full hour. In a time zone with half hours, a day starts and ends 30 minutes early.
- **Missing conversions stay empty.** Adport does not turn them into zero.

## Technical details

<!-- accordion -->

### Money in raw results

`reddit_report` returns Reddit's own values: spend, bids, budgets, CPC and CPM in micros, and total conversion value in cents. In normal reports, Adport converts both to whole units of the account's currency. See [detailed reports](reddit-audiences.md#detailed-reports).

### Permissions

The command line asks for permanent access (`duration=permanent`) and stores the refresh token on your machine. To send conversions, connect with `adport connect reddit --conversions`, which also asks for `adsconversions`.

### Direct API tools

`reddit_api_read`, `reddit_api_create`, `reddit_api_update` and `reddit_api_delete` are for advanced local use and are not offered in Adport Cloud. See [native API tools](../native-api-tools.md).

### What is not covered

Reddit Max, data deletion jobs and other special formats are not covered.

### What was tested

The requests were checked against Reddit's [v3 API definition](https://ads-api.reddit.com/api/v3/openapi.json) on 2026-11-03. On a real account, reading campaigns and reports worked, and so did a preview that changed nothing. The tools for ad groups, creative, audiences, conversions and catalogs have not yet been verified on a live account.

<!-- /accordion -->
