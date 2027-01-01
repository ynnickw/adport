# eBay Ads

Report on eBay Promoted Listings, check which programs a seller may use, and change status, budgets and ad rates. [Who can apply a preview?](../approving-changes.md)

## Connect

<!-- tabs -->

### Adport Cloud

eBay Ads must be enabled for your project.

1. **Open Accounts → Ad platforms**, choose eBay Ads, then **Connect**. Only owners and admins can do this.
2. **Sign in as the seller** and grant access.
3. **Enable the marketplaces** your assistant may use. Each one uses one ad account slot.

Disconnecting removes the access from Adport. To revoke it at eBay too, follow the link to the seller's eBay account settings.

### Command line

1. **Create a keyset** in the [eBay developer portal](https://developer.ebay.com/my/keys), for Production or Sandbox. Note the App ID (client ID) and the Cert ID (client secret).
2. **Create a RuName** under **User Tokens → Get a Token from eBay via Your Application**. This is eBay's name for a redirect address.
3. **Fill in the RuName.** Enter your privacy policy address, and set the **Auth Accepted URL** to an HTTPS page you control. eBay adds `code` and `state` to that address.
4. **Set the Cert ID** as `EBAY_CLIENT_SECRET` in your shell. Adport never asks for it.
5. **Connect:**

   ```sh
   adport connect ebay
   ```

6. **Answer the questions:** App ID, RuName, `production` or `sandbox`, and the marketplaces (`EBAY_US` by default).
7. **Sign in as the seller,** grant access, then paste the full address of the page eBay sent you to.

Access lasts about 18 months, and the CLI shows the end date. It ends earlier if the seller changes the password or user ID. `adport disconnect ebay` removes only the local copy.

<!-- /tabs -->

## Try it

```prompt
Which US eBay campaigns had attributed sales in the last 30 days?
```

```prompt
Is this seller eligible for Priority campaigns on eBay Germany?
```

```prompt
Preview raising the ad rate of this General campaign to 6.5%.
```

## What you can do

| Campaign type | You pay | What you can change |
| --- | --- | --- |
| General | A percentage of each sale, the ad rate | Status, name, dates, ad rate, end, delete |
| Priority | For each click, within a daily budget | Status, name, dates, daily budget, end, delete |

| Tool | What it does |
| --- | --- |
| `ebay_advertising_eligibility` | Shows if a marketplace can use General and Priority, with the reason and next step if not |
| `ebay_list_campaigns` | Lists the campaigns of a marketplace. Filter by status or campaign type |
| `ebay_ads` | Lists the promoted listings of a campaign with ad rate and status. `limit` goes up to 5,000 |
| `campaign_set_status` | Pauses a running campaign or resumes a paused one |
| `ad_set_status` | Pauses or activates one ad of a Priority campaign. Needs `campaign_id` |
| `campaign_set_budget` | Changes the daily budget of a Priority campaign |
| `campaign_rename` | Renames a campaign and keeps its dates |
| `ebay_set_campaign_schedule` | Changes when a campaign starts and ends. `end_time: null` removes the end |
| `ebay_set_ad_rate` | Changes the ad rate of a General campaign |
| `ebay_end_campaign` | Ends a campaign for good. It cannot run again |
| `ebay_delete_campaign` | Deletes a campaign that has ended |

For `ad_set_status` and the three shared `campaign_*` tools, set `provider` to `ebay`.

> [!NOTE]
> You cannot create a new eBay campaign with Adport, but you can [copy a Priority campaign](../duplicate-campaigns.md). Create other campaigns in Seller Hub and manage them here.

### Limits for changes

| Change | Limit |
| --- | --- |
| Status | Pause only from `RUNNING`, resume only from `PAUSED` |
| End and delete | End only from `RUNNING` or `PAUSED`, delete only from `ENDED` |
| Name | Up to 80 characters, without `<` or `>`, and different from your other campaigns |
| Dates | Not in the past. The start can only change before the campaign has started. An ended campaign cannot be extended |
| Daily budget | `daily_budget` in the marketplace's currency, for example `55.25`. At least 0.50 |
| Budget changes per day | 15 for each campaign, set by eBay |
| Ad rate | 2.0% to 100.0% with one decimal, only for rules-based campaigns with a `FIXED` rate |

An ad rate is a share of each sale, not an amount of money. Your budget limits in Adport therefore do not apply to it.

## Marketplaces and eligibility

Each marketplace is a separate account in Adport, because campaigns, currency and report days belong to it. Adport supports `EBAY_US`, `EBAY_GB`, `EBAY_DE`, `EBAY_AU`, `EBAY_FR`, `EBAY_IT`, `EBAY_ES` and `EBAY_CA`.

You see only marketplaces where the seller can use General or Priority. If there are none, the error gives the reason:

| Reason | What it means |
| --- | --- |
| `NOT_ENOUGH_ACTIVITY` | Too few recent sales. Sellers rated Above Standard or Top Rated usually become eligible within a few weeks |
| `NOT_IN_GOOD_STANDING` | The seller level is Below Standard. eBay blocks new campaigns and edits, and pauses existing ones (`SYSTEM_PAUSED`) until the level recovers |
| `RESTRICTED` | The program is by invitation and the seller is not approved. This is typical for Priority |

## Read the reports

| Topic | How it works |
| --- | --- |
| Levels | Account and campaign. For listings, use `ebay_ads` |
| Spend | eBay's ad fees |
| Conversions | Attributed sales |
| Conversion value (`conversion_value`) | The amount of those sales, with shipping and taxes |
| Attribution | Sales within 30 days of a click. eBay corrects sales and fees for up to 72 hours |
| Currency | The marketplace's currency: USD, GBP, EUR, AUD or CAD |
| Days | Start at midnight in the marketplace's time zone |

- **Only ads on eBay itself** are included. Draft and deleted campaigns are left out.
- **Missing values stay empty,** never zero. If eBay leaves out the ad fees of one day with sales, the total for the campaign stays empty too. A report without data has no rows.
- **Reports take time.** Adport waits up to about 90 seconds. eBay allows 200 report calls per hour for each seller.

## Technical details

<!-- accordion -->

### Permissions and credentials

| Scope | Used for |
| --- | --- |
| `https://api.ebay.com/oauth/api_scope/sell.marketing` | Reading and changing campaigns |
| `.../sell.marketing.readonly` | Reading campaigns |
| `.../sell.account.readonly` | Eligibility |
| `.../commerce.identity.readonly` | The seller's permanent user ID, so Adport Cloud can act on eBay's account deletion notices |

The CLI requests the identity scope too, so one consent works everywhere. Token refreshes ask only for the three Sell scopes, so older grants keep working. The refresh token does not rotate.

The CLI checks `state` and eligibility before it stores the grant in `credentials.json` with file mode `0600`. Without stored credentials, the CLI and MCP server read these variables:

| Variable | Value |
| --- | --- |
| `EBAY_CLIENT_ID` | App ID |
| `EBAY_CLIENT_SECRET` | Cert ID |
| `EBAY_REFRESH_TOKEN` | The seller's refresh token |
| `EBAY_ENVIRONMENT` | `production` or `sandbox` |
| `EBAY_MARKETPLACE_IDS` | Marketplaces, separated by commas |

Sandbox uses `api.sandbox.ebay.com` and `auth.sandbox.ebay.com`. To set up eBay for your own hosted installation, see [platform sign-in](cloud-onboarding.md#ebay).

### How eligibility is checked

Adport calls `getAdvertisingEligibility` for each selected marketplace with the header `X-EBAY-C-MARKETPLACE-ID`. It keeps marketplaces where General or Priority is `ELIGIBLE`.

### How changes are verified

- **Before a change,** Adport reads the campaign and checks that it belongs to the selected marketplace. Previews are checks by Adport, because eBay has no test mode for these calls.
- **After a change,** eBay returns an empty answer. Adport reads the campaign again and warns you if the new value is not visible yet.
- **Status** uses `pauseCampaign` and `resumeCampaign`. The internal operations are `ebay_set_campaign_status` and `ebay_set_budget`.
- **Budgets** are sent as `{ daily: { amount: { currency, value: "55.25" } } }`. The preview reports `budgetDeltas` in micros, so your budget caps apply.
- **Ad rates** are sent as `{ adRateStrategy: "FIXED", bidPercentage: "6.5" }` and shown as a field change, such as `5.0%` → `6.5%`.

### Error codes

Errors keep eBay's `errorId` as `provider_code`. If the seller has to act, the message says what to do.

| Code | Meaning |
| --- | --- |
| 36167 | Daily budget change under 0.50. Adport rejects it before it calls eBay |
| 35077 | Seller level |
| 35089 | Invitation only |
| 36408 | Pricing policy |

### Report requests

Adport creates a report with `createReportTask` (`reportFormat: TSV_GZIP`), checks `getReportTask` until `SUCCESS`, then downloads the `.tsv.gz` file with `getReport`. A `FAILED` or still pending task returns an error with the report task ID.

| | General | Priority |
| --- | --- | --- |
| Report | `CAMPAIGN_PERFORMANCE_SUMMARY_REPORT` | `ALL_CAMPAIGN_PERFORMANCE_SUMMARY_REPORT` |
| Dimensions | `campaign_id`, `day` | `campaign_id` |
| Traffic | `impressions`, `clicks` | `cpc_impressions`, `cpc_clicks` |
| Fees | `ad_fees` | `cpc_ad_fees_listingsite_currency` |
| Sales | `sales` | `cpc_attributed_sales` |
| Sales amount | `sale_amount` | `cpc_sale_amount_listingsite_currency` |

- **Batches:** General reports send up to 1,000 `campaignIds` at a time. Campaign lists use `getCampaigns` with `limit=500` and `offset`, filtered by `marketplaceId`.
- **Currency:** eBay does not label the currency of `ad_fees` and `sale_amount` in General reports.
- **Dates:** `dateFrom` and `dateTo` carry the marketplace's offset, for example `2026-11-01T00:00:00-07:00` on `EBAY_US`. A range that ends today stops at the last full minute, because eBay rejects future times. Presets such as `today` use UTC. In the hours before that day starts in the marketplace, the report has no rows.
- **Coverage:** `ON_SITE` data only. The account level adds up the campaign rows. If eBay leaves a value empty for one campaign, the account total of that metric stays empty too. `ad_group` and `ad` are not supported.
- **Calculated metrics:** CTR, CPC, CPM, CPA and ROAS stay empty when their denominator is missing or zero.
- **Unknown columns or values** cause an error with the column names. Adport does not guess.

### What was tested

The contracts were checked against eBay's official documents in December 2026. Automated tests use mocked answers in that format. A live Sandbox test is still pending.

eBay does not document the exact column names in the downloaded file. Adport expects the requested names and reports an error if they differ.

### eBay references

| Area | Source |
| --- | --- |
| Promoted Listings | [Marketing and promotions guide](https://developer.ebay.com/develop/guides/sell/marketing-and-promotions-guide) |
| Consent and RuName | [Getting user consent](https://developer.ebay.com/api-docs/static/oauth-consent-request.html), [Getting your redirect_uri value](https://developer.ebay.com/api-docs/static/oauth-redirect-uri.html) |
| Tokens | [Authorization code grant](https://developer.ebay.com/api-docs/static/oauth-auth-code-grant-request.html), [Refresh token request](https://developer.ebay.com/api-docs/static/oauth-refresh-token-request.html) |
| Eligibility | [getAdvertisingEligibility](https://developer.ebay.com/api-docs/sell/account/resources/advertising_eligibility/methods/getAdvertisingEligibility), [Promoted Listings eligibility](https://developer.ebay.com/api-docs/sell/static/marketing/pl-verify-eligibility.html), [Account API v1](https://developer.ebay.com/api-docs/master/sell/account/openapi/3/sell_account_v1_oas3.json) |
| Campaigns, ads, budgets, ad rate | [Marketing API v1.23.2](https://developer.ebay.com/api-docs/master/sell/marketing/openapi/3/sell_marketing_v1_oas3.json), [CampaignStatusEnum](https://developer.ebay.com/api-docs/sell/marketing/types/pls:CampaignStatusEnum) |
| Reports | [Promoted Listings reporting](https://developer.ebay.com/api-docs/sell/static/marketing/pl-reports.html) |

<!-- /accordion -->
