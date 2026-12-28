# TikTok Ads

Report on TikTok Ads, check which campaigns deliver and prepare changes from your assistant. You approve every change before it reaches your account.

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Ad platforms** in your project and choose TikTok Ads.
2. **Sign in with TikTok.** Use a login that can open the advertiser account.
3. **Choose the advertisers** your assistant may use, then save.

If you also work with product catalogs, [give the project access to each catalog](tiktok-catalog-lifecycle.md#project-scoped-catalog-access). Connecting an advertiser does not include its catalogs.

### Command line

You need your own TikTok Business API app. A sandbox is available for development. Live advertisers need an app that TikTok has approved.

1. **Create an app.** Register in the [TikTok Business API portal](https://business-api.tiktok.com/portal) and create an app there.
2. **Get an access token.** For development, create a sandbox advertiser and generate its token. For live accounts, complete TikTok's app review and authorize your advertiser.
3. **Connect.** Choose sandbox or production, then enter the app ID, app secret and access token:

   ```sh
   adport connect tiktok
   ```

> [!NOTE]
> Sandbox credentials do not work with live accounts. Choose the environment your token belongs to.

<!-- /tabs -->

## Try it

```prompt
Report TikTok campaign spend, clicks and conversions for the last seven days.
```

```prompt
List my TikTok campaigns with their budgets and delivery status.
```

```prompt
Preview pausing the TikTok campaign I name. Do not apply it yet.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| [Campaigns, ad groups and ads](tiktok-campaign-setup.md) | Results, budgets, bids, targeting, status | New campaigns and ads, copy, media, budget, bids, status |
| [Rules and Pixels](tiktok.md) | Automated rules and their history, Pixels, event statistics | Pixel name and matching settings |
| [Conversions from your server](tiktok-events.md) | Event sets | Send store sales, phone orders and leads, new event sets |
| [Custom audiences](tiktok-custom-audiences.md) | Status, coverage, expiry | Customer files, members, name, deletion |
| [Rule and lookalike audiences](tiktok-audience-authoring.md) | Event sources, identities | New audiences, lookalike refresh |
| [Audience sharing](tiktok-audience-sharing.md) | Who an audience is shared with | Share, stop sharing |
| [Catalogs](tiktok-catalog-lifecycle.md) | Access and creation settings | Create, move to a Business Center, delete |
| [Product sets and feeds](tiktok-catalog-products.md) | Products, sets, feeds, import status | Product sets, feeds, CSV imports |
| [Catalog products](tiktok-json-products.md) and [videos](tiktok-catalog-videos.md) | Products, videos, processing status | Add, update, remove |
| [Catalog event sources](tiktok-catalog-event-sources.md) | Linked apps and Pixels | Link, unlink |
| [Change history](tiktok-change-history.md) | Who changed what, when and with which tool | |

## What to know

- **Previews are local.** TikTok cannot check a change without applying it, so it can still reject one you approved.
- **Paused is called `DISABLE`.** That is TikTok's name for a paused campaign, ad group or ad.
- **Sales, app and lead campaigns** use TikTok's newer campaign type, [Upgraded Smart+](tiktok-campaign-setup.md#sales-app-and-lead-campaigns).
- **Budgets** are in the advertiser's currency. TikTok rejects a new campaign budget below 105% of what is already spent.
- **Purchase value has a misleading name.** In `tiktok_report`, `total_complete_payment_rate` is the total purchase value. `complete_payment_roas` is the return on ad spend for purchases.

## Permissions

A successful sign-in does not unlock every feature. Your access also depends on what TikTok approved for the developer app and on your role for the advertiser or Business Center.

If campaigns work but Pixels fail with error `40001`, see [Pixel permission recovery](tiktok.md#pixel-permission-recovery).

If `tiktok_identities` fails with error `40001`, see [Profile permission recovery](tiktok.md#profile-permission-recovery). You need a profile ID to create ads.

If an ad, its cover or `tiktok_music` fails with error `40001`, see [Creative permission recovery](tiktok.md#creative-permission-recovery).

## Technical details

<!-- accordion -->

### Other API endpoints

`tiktok_api_read` calls any documented TikTok Business API v1.3 `GET` endpoint for the selected advertiser. `tiktok_api_create`, `tiktok_api_update` and `tiktok_api_delete` cover documented write endpoints, with the usual preview.

They cannot be used to get around safety rules. Budget, bid and target ROAS edits need their own tools, and so do changes to catalogs. Automated rules [cannot be changed](tiktok.md#rules-are-read-only).

### IDs and errors

- IDs stay text, so long TikTok IDs are never rounded.
- A permission error stays an error. Adport does not show it as an empty list.
- If the result of a change is unclear, Adport does not send it again. See [If the result is unclear](../approving-changes.md#if-the-result-is-unclear).

<!-- /accordion -->
