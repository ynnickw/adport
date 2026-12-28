# Google Ads

Report on Google Ads, find wasted spend and prepare changes from your assistant. You approve every change before it reaches your account.

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Ad platforms** in your project and choose Google Ads.
2. **Sign in with Google.** Use a login that can open the ad account.
3. **Choose the accounts** your assistant may use, then save. If you sign in through a manager account, check that you select the right client account.

### Command line

You need a Google Cloud project with Google Ads API access. You do not need a developer token. Google retired those in September 2026.

1. **Check your API access.** Open the Google Ads API overview in Google Cloud Console. Production accounts need Explorer, Basic or Standard access. Test access is not enough.
2. **Enable the Google Ads API** and set up the OAuth consent screen. Give the app a truthful name such as `Adport Local - Acme`. Google shows your name as the developer.
3. **Create an OAuth client** of type **Desktop app** and download its JSON file.
4. **Connect.** Enter the path to the JSON file, then sign in with Google:

   ```sh
   adport connect google
   ```

5. **Add your manager account** if you use one. Adport asks for the ID that Google calls `login-customer-id`.

> [!NOTE]
> Google may show an "unverified app" warning, because the app is your own. While you are testing, add yourself as a test user. In testing mode, Google can end the sign-in after about seven days. Publish the consent screen to avoid that.

<!-- /tabs -->

## Try it

```prompt
Compare Google Ads spend and conversions for the last seven days with the seven days before.
```

```prompt
Find search terms with spend but no conversions. Explain any reporting limits.
```

```prompt
Preview a 10% lower daily budget for the campaign I name. Do not apply it yet.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| Campaigns and ad groups | Spend, results, status, bidding | Status, budget, bidding, name, start and end dates, new paused campaigns, delete |
| [Keywords](google-keywords.md) | Ideas, search volume, search terms | Keywords, landing pages, negative lists |
| Ads and [assets](google-assets.md) | Ad copy, images, sitelinks, labels | Responsive search ads, assets, labels |
| [Targeting](google-targeting.md) | Locations, languages, devices, schedule | The same |
| [Audiences](google-audiences.md) | Size, match rate, where they are used | Customer lists, use in campaigns |
| [Conversions](google-conversions.md) and [goals](google-conversion-goals.md) | Conversion actions and tracking | Actions, goals, imported conversions |
| [Experiments](google-experiments.md) | Status, arms, errors | Setup, start, end |
| [Performance Max](google-performance-max.md) | Asset groups and assets | Campaigns, asset groups, brand settings |
| [Change history](google-change-history.md) | Who changed what and when, also outside Adport | Not needed |

## Start and end dates

`google_set_campaign_schedule` changes when a campaign starts and ends. The dates are in the account's time zone, and both days are included.

- **No end date:** send `end_time: null`.
- **Start date:** Google does not let you change it once the campaign has started.
- **Time of day:** Google accepts only full days for some campaign types, such as Search.

> [!WARNING]
> A campaign that has ended but is still enabled can start to spend again as soon as you move its end date. The preview tells you when this applies.

## Delete campaigns, ad groups and ads

`google_remove_entity` deletes one campaign, ad group or ad. Google calls this "remove" and checks the request during the preview.

- **It is permanent.** Google cannot restore it. Pause it instead if you may need it again.
- **Everything inside stops too.** If a campaign has its own budget, Google removes that as well.
- **Past results stay** in reports.
- **Campaigns of an experiment** are refused. Use the [experiment tools](google-experiments.md).

## Ask for any report field

Google Ads has its own query language, GAQL. `google_gaql` runs a query against every resource and field your login can read, so an assistant can answer questions that have no dedicated tool. It returns 200 rows unless you ask for more, up to 10,000, and says when it left rows out.

`google_field_metadata` helps it write a correct query. It looks up to 20 exact names, such as `campaign.status` or `metrics.cost_micros`, and returns their type, possible values and which fields can be combined.

> [!TIP]
> Google gives money in micros in these raw results. One million micros is one unit of the account's currency.

## Technical details

<!-- accordion -->

### Existing credentials

Older credential files and `google-ads.yaml` imports still work. A saved developer token is ignored, and you do not need to connect again. See [Google's guidance on developer tokens](https://developers.google.com/google-ads/api/docs/api-policy/developer-token).

Refresh tokens from the command line are stored only on your machine. If you run your own hosted installation, also check the IAM contacts of your Google Cloud project for notices about API compliance.

### Field lookups

`google_field_metadata` uses Google's [GoogleAdsFieldService](https://github.com/googleapis/googleapis/blob/57aa4dbce5d23b2115b2732b10dcb7ddc8e8698d/google/ads/googleads/v25/services/google_ads_field_service.proto). It reads no customer data. `account_id` only selects the connection.

- **Compatibility lists** can include `selectableWith`, `attributeResources`, metrics and segments. They help to build a query. They do not prove that a campaign supports a change.
- **More results:** pass `next_page_token` as `page_token` with the same field names and options. An empty page can still have a next page.

### Drafts

Drafts from experiments are hidden by default. Set `include_drafts` on GAQL and ad reads to see them.

<!-- /accordion -->
