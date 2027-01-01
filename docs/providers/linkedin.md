# LinkedIn Ads

Report on LinkedIn Ads, see which professional groups you reach and prepare campaign, ad and lead form changes from your assistant. [Who can apply a preview?](../approving-changes.md)

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Ad platforms** in your project and choose LinkedIn Ads.
2. **Sign in to LinkedIn** with a member who has access to the ad account.
3. **Choose the accounts** your assistant may use, then save.

LinkedIn also asks for access to your Page posts. Adport uses it only for the posts behind your sponsored ads. An older connection without this access keeps working. Connect LinkedIn again if your assistant cannot read a post.

Which platforms are available depends on each platform's approval of Adport. Your role in LinkedIn still counts: a viewer cannot change anything.

### Command line

You need your own [LinkedIn developer app](https://www.linkedin.com/developers/apps) with Advertising API approval, and a member with access to the ad account.

1. **Create the app** and link it to a real LinkedIn Company Page. A member profile is not enough.
2. **Get approval** for the Advertising API product. Adport uses the permissions `rw_ads` and `r_ads_reporting`. To read and change the posts behind sponsored ads, add `r_organization_social` and `w_organization_social`. [Customer lists](linkedin-audiences.md#the-permission) and [sending conversions](linkedin-conversions.md#the-permission-to-send) need two more products.
3. **Generate an access token** with the token generator in LinkedIn's Developer Portal.
4. **Set the token** as `LINKEDIN_ACCESS_TOKEN` in your environment. Do not paste it into chat, issues or shell history.
5. **Connect:**

   ```sh
   adport connect linkedin
   ```

Adport replaces an older connection only after it has found your accounts with the new token.

> [!NOTE]
> LinkedIn access tokens last 60 days by default. After that, generate a new token and connect again. Only approved Marketing Developer Platform partners can renew tokens automatically.

<!-- /tabs -->

## Try it

```prompt
Compare LinkedIn campaign spend, clicks and reported website conversions for the last 30 days.
```

```prompt
Which industries and seniorities saw my LinkedIn ads last month? Explain any gaps in the data.
```

```prompt
Preview a new daily budget of 80 for the LinkedIn campaign I name. Do not apply it yet.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| [Campaigns and groups](linkedin-campaigns.md) | Settings, status, budgets, bids | New campaigns and groups, status, budget, bid, schedule |
| [Targeting](linkedin-campaigns.md#change-targeting) | Targeting options, saved audiences | Campaign targeting, saved audiences |
| [Planning](linkedin-campaigns.md#plan-bids-and-budgets) | Bid ranges, budget limits, forecasts | Nothing, these are estimates |
| [Ads and media](linkedin-creatives.md) | Ad copy, previews, media library | Text ads, sponsored content, images, video, PDFs |
| [Lead forms](linkedin-lead-forms.md) | Form settings, not the leads | Draft forms, edits, forms on ads |
| [Audiences](linkedin-audiences.md) | Customer lists, website visitors, their size | Customer lists |
| [Conversions](linkedin-conversions.md) | Rules, Insight Tags, campaign links | Rules, Insight Tag, campaign links, leads and sales |
| [Demographic reports](linkedin-demographics.md) | Results by job, industry, company and place | Nothing, read only |

## How reports work

You can report on the account, campaigns or ads. LinkedIn has no ad groups, so Adport rejects an ad group report and does not relabel campaigns. You can list campaign groups separately.

- **Currency:** amounts are in the account's currency. Nothing is converted.
- **Dates:** days are UTC, and the start and end date are both included.
- **Conversions:** they are website conversions, counted by the rules you set in LinkedIn. Adport does not apply its own attribution window.
- **Empty reports:** they can mean no activity or no permission to read reports. Seeing an account does not prove that you can report on it.
- **Large reports:** LinkedIn returns at most 15,000 rows and has no next page. Adport marks a report at that limit as possibly cut off.

> [!TIP]
> If a report hits the 15,000-row limit, ask for a shorter period.

## Limits to know

- **Political ads:** you cannot create or activate political campaigns. You must confirm that the advertiser is not political, and your assistant must not assume it.
- **New campaigns** are paused and empty. Add ads and lead forms separately, or [copy a campaign](../duplicate-campaigns.md) with its ads.
- **Shared group budgets:** dynamic budgets that campaigns in a group share are rejected.
- **Posts on your Company Page** need extra Page permissions. An ads connection does not include them, and Adport does not add them for you.
- **Previews** are checked by Adport only. LinkedIn can still reject a change, for example because of eligibility, targeting, ad format, minimum bid or budget.

## Technical details

<!-- accordion -->

### Token settings for the command line

| Variable | Use |
| --- | --- |
| `LINKEDIN_ACCESS_TOKEN` | The access token. Required |
| `LINKEDIN_EXPIRES_AT` | When it expires, in Unix milliseconds |
| `LINKEDIN_REFRESH_TOKEN`, `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | The complete set for automatic renewal. Approved partners only |
| `LINKEDIN_REFRESH_EXPIRES_AT` | When the refresh token expires, in Unix milliseconds |

- **Storage:** credentials are saved in `~/.config/adport/credentials.json` with mode 0600. They do not go through Adport Cloud.
- **Renewal:** a refresh token lasts one year by default, and using it does not restart that year. Adport saves renewed tokens. If you only use environment variables, you must save them yourself.
- **Your own sign-in flow:** the package exports `buildLinkedInAuthUrl` and `exchangeLinkedInCode`. They need your own registered HTTPS callback. The CLI does not open a local HTTP callback.

See LinkedIn's guides to the [authorization flow](https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow) and [refresh tokens](https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens).

### Account and lists

`linkedin_get_account` reads the settings, status and organization of one account. It does not prove that billing is ready or that you have Page permissions. Lists of accounts, campaigns and groups include inactive campaigns and continue with `metadata.nextPageToken`.

### Report fields

Reports use one account per request, `timeGranularity=ALL` and these LinkedIn fields: `costInLocalCurrency`, `impressions`, chargeable `clicks`, `externalWebsiteConversions` and `conversionValueInLocalCurrency`. Missing metrics stay missing.

LinkedIn can widen older `ALL` queries to full months. Adport checks the returned dates and refuses to label a wider period as the one you asked for.

### Errors

A rejected request shows LinkedIn's status and error codes, the fields that failed, numeric limits and a correlation ID if there is one. Free text and submitted values are left out. Adport does not repeat a failed change. See [LinkedIn's error schema](https://learn.microsoft.com/en-us/linkedin/marketing/error-responses?view=li-lms-2026-08).

### API version and references

Requests use `Linkedin-Version: 202608` and `X-Restli-Protocol-Version: 2.0.0`. Reading the details of a single ad uses `202610`, and sending conversions uses `202611`. The core API was reviewed on 2026-08-31, sponsored content and ad details on 2026-11-04.

- [Accounts](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-accounts?view=li-lms-2026-08)
- [Reporting](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ads-reporting?view=li-lms-2026-08) and [metrics](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ads-reporting-schema?view=li-lms-2026-08)
- [URL encoding](https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/protocol-version)

### What was tested

Most operations are tested with example data that follows LinkedIn's documentation, not with live accounts. Live checks in November 2026 covered an image upload, a library rename, a PDF upload and a lookup of location names. One live attempt to create a paused campaign was rejected by LinkedIn. The guides give the details for their area.

<!-- /accordion -->
