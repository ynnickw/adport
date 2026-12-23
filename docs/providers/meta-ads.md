# Meta Ads

Report on Facebook and Instagram ads, compare ad sets and prepare changes from your assistant. You approve every change before it reaches your account.

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Ad platforms** in your project and choose Meta Ads.
2. **Sign in with Facebook.** Use a login that has permission for the business and the ad account.
3. **Choose the ad accounts** your assistant may use. If you manage several clients, check the business and account IDs first.
4. **Choose Facebook Pages** if your assistant should read them. No Page is selected at the start. Then save.

### Command line

You need your own Meta Business app and a system-user token. Use this for ad accounts you control.

1. **Create an app** of type Business in Meta for Developers and add the Marketing API.
2. **Create a system user** in Business Settings and assign the ad accounts to it.
3. **Generate a token** with `ads_read` and `ads_management`.
4. **Connect** and enter the token when you are asked:

   ```sh
   adport connect meta
   ```

The app ID and app secret are optional. They let Adport run diagnostics on the token.

> [!NOTE]
> Use a system-user token if you can. Extended user tokens normally expire, and you then have to connect again. For the assets of other businesses, Meta may require App Review and business verification.

<!-- /tabs -->

Instagram ads come through the Meta ad account. You do not connect a personal Instagram login.

## Try it

```prompt
Compare Meta campaign spend and results over the last seven days. State the attribution window.
```

```prompt
Which Meta ad sets have the highest cost per reported result? Show the underlying metrics.
```

```prompt
Preview pausing the Meta campaign I name. Do not apply it yet.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| [Campaigns and ad sets](meta-campaigns.md) | Results, status, budgets, bidding | Create, copy, rename, delete, status, budgets, bidding, dates |
| [Targeting](meta-campaigns.md#choose-the-audience) | Ad set targeting, interests, behaviors, demographics, delivery estimates | Ad set targeting |
| [Ads and previews](meta-ad-creation.md) | Ads and creatives, how an ad looks in each placement | Up to 50 ads at once, flexible ads, copies of ads |
| [Media](../creative-media.md) | Images and videos | Image and video uploads |
| [Audiences](meta-audiences.md) | Custom and lookalike audiences, where they are used | Customer lists with your customers, website and lookalike audiences |
| [Custom conversions](meta-conversions.md) | Definitions, statistics, pixels, where they are used | Create, edit, delete |
| [Conversions from your server](meta-server-events.md) | Match quality, missing and late events | Send store sales, phone orders and leads |
| [A/B tests](meta-ab-tests.md) | Tests, versions, results | Start, change, cancel |
| [Change history](meta-change-history.md) | Who changed what and when, also outside Adport | Not needed |
| [App campaigns](meta-app-campaigns.md) | Your apps and store links | App campaigns and ad sets, SKAdNetwork |
| Facebook Pages | Your Pages and recent posts | Not available |

Meta does not let you edit a creative. To change an ad, create a new creative and attach it. If the ad is running, it keeps running, and Meta may review it again.

## What to know about reports

- **Conversions** in Adport's cross-platform report are purchases, using Meta's `omni_purchase`. For leads, installs or other results, ask for the Meta result by name. The assistant then uses `meta_insights`.
- **Attribution** follows your Meta settings. A Meta conversion and a Google conversion can count the same sale. See [Report metrics](../reporting-semantics.md).
- **Money** is in whole currency units in reports. Budgets in campaign and ad set lists use the smallest unit, such as cents.
- **Delivery estimates** are not a promise of results.

## Technical details

<!-- accordion -->

### How previews are checked

For new campaigns and ad sets, Meta checks the request during the preview. Audiences, custom conversions, deletions and copies of campaigns and ad sets have no such check at Meta. Their previews show `serverValidated: false`, and Meta decides when you approve the change.

### Several changes in a row

Meta accepts one edit per campaign, ad set or ad every 30 seconds and counts its own check as an edit. If you approve a change right after its preview, Adport waits up to 31 seconds and sends it once more. If the check itself is refused, the preview says that Meta did not check the change in advance.

### Budgets

A budget belongs to the campaign or to the ad set. `meta_set_budget` changes a daily budget and `meta_set_lifetime_budget` a lifetime budget. Pass the ID of the campaign or ad set that owns the budget.

### Facebook Pages in Adport Cloud

Your assistant only reads the Pages you selected, even if Facebook granted more. Ads can also run under a Page that Facebook did not list, if Meta allows it for the ad account. When you sign in again, the Page selection is cleared and you choose again. More in [Meta Page selection](../cloud/meta-page-selection.md).

### API version

Adport uses Marketing API v26.0. On the command line, the [native API tools](../native-api-tools.md) reach objects that have no dedicated tool.

<!-- /accordion -->
