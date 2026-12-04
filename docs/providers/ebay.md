# eBay Ads (Promoted Listings)

Provider for eBay [Promoted Listings](https://developer.ebay.com/develop/guides/sell/marketing-and-promotions-guide)
through the Sell Marketing API v1 and the Sell Account API v1. It covers General
campaigns (cost per sale, a percentage ad rate) and Priority campaigns (cost per
click, a daily budget). The CLI, MCP server and Adport Cloud share one set of tools.

## Accounts are marketplaces

One connection is one eBay seller. Adport uses the marketplace ID as the account ID
(`EBAY_US`, `EBAY_GB`, `EBAY_DE`, `EBAY_AU`, `EBAY_FR`, `EBAY_IT`, `EBAY_ES`, `EBAY_CA`),
because campaigns, currency and report days belong to a marketplace. Account listing
calls `getAdvertisingEligibility` for each selected marketplace with the required
`X-EBAY-C-MARKETPLACE-ID` header and keeps marketplaces where General or Priority is
`ELIGIBLE`. When none qualifies, the error names each program's reason:

| Reason | Meaning and next step |
| --- | --- |
| `NOT_ENOUGH_ACTIVITY` | Not enough recent sales. Accounts in good standing (Above Standard or Top Rated) usually become eligible within a few weeks. |
| `NOT_IN_GOOD_STANDING` | Below Standard seller level. eBay blocks campaign creation and edits and pauses existing campaigns (`SYSTEM_PAUSED`) until the level recovers. |
| `RESTRICTED` | Invite-only program the seller is not approved for (typically Priority). |

`ebay_advertising_eligibility` shows the same check for one marketplace at any time.

## Connect locally

1. In the [eBay developer portal](https://developer.ebay.com/my/keys), create a
   Production or Sandbox keyset. Note the App ID (client ID) and Cert ID (client secret).
2. Under **User Tokens → Get a Token from eBay via Your Application**, create a RuName
   (eBay redirect URL name). Fill in the privacy policy URL and set the **Auth Accepted
   URL** to an HTTPS page you control. eBay appends `code` and `state` to that page.
3. Export the Cert ID as `EBAY_CLIENT_SECRET` in your shell. Adport never asks for it at
   a prompt.
4. Run `adport connect ebay`. Enter the App ID, the RuName, `production` or `sandbox`
   and the marketplaces to use (default `EBAY_US`). Sign in as the seller, grant access,
   then paste the full address of the page eBay redirected you to. Adport checks the
   `state`, exchanges the code, verifies marketplace eligibility and only then stores
   the grant in `credentials.json` (mode 0600).

Requested scopes: `https://api.ebay.com/oauth/api_scope/sell.marketing`,
`.../sell.marketing.readonly`, `.../sell.account.readonly` and
`.../commerce.identity.readonly`. The identity scope lets Adport Cloud read the seller's
immutable eBay user ID so it can honor eBay account deletion notices; the CLI requests
it too, so one consent works everywhere. Token refreshes ask only for the three Sell
scopes, a subset that eBay allows, so grants made before the identity scope existed keep
working. The refresh token lasts
about 18 months and does not rotate; the CLI prints its expiry date. eBay revokes it when
the seller changes the account password or user ID. Without stored credentials the CLI
and MCP server read `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `EBAY_REFRESH_TOKEN`,
`EBAY_ENVIRONMENT` (`production` or `sandbox`) and `EBAY_MARKETPLACE_IDS`
(comma-separated). Sandbox uses `api.sandbox.ebay.com` and `auth.sandbox.ebay.com`.
`adport disconnect ebay` removes the local copy only; the seller revokes access in the
eBay account settings.

## Connect in Adport Cloud

Operator setup:

1. Configure `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `EBAY_RU_NAME` and
   `EBAY_ENVIRONMENT`, and set the RuName's Auth Accepted URL to
   `<ADPORT_CLOUD_BASE_URL>/api/oauth/ebay/callback`.
2. Register the Marketplace Account Deletion endpoint. eBay does not activate a
   Production keyset until this is done. Generate a verification token of 32 to 80
   characters (letters, digits, `_` and `-`), set it as
   `EBAY_DELETION_VERIFICATION_TOKEN` and deploy. Then, in the developer portal, open
   **Application Keys → Notifications** for the keyset (the **Alerts & Notifications**
   page), select **Marketplace Account Deletion**, save an alert email, and enter:
   - Notification endpoint URL: `<ADPORT_CLOUD_BASE_URL>/api/ebay/account-deletion`,
     exactly as Adport derives it (no trailing slash). eBay hashes the URL into the
     challenge, so any difference fails validation.
   - Verification token: the same value as `EBAY_DELETION_VERIFICATION_TOKEN`.

   Saving sends `GET ?challenge_code=…`, which the endpoint answers with
   `{"challengeResponse": sha256_hex(challengeCode + verificationToken + endpoint)}`.
   Then use **Send Test Notification**: a signed test notice for an unknown seller is
   acknowledged with `204`.
3. Set `EBAY_OAUTH_ENABLED=true`. eBay is behind the new-provider rollout allowlist
   (`ADPORT_PROVIDER_TEST_ORGANIZATION_IDS`).

An owner or admin chooses **Connections → eBay Ads → Connect**, signs in as the seller,
then enables the eligible marketplaces; each uses one advertising account slot. The
vault stores the seller's refresh token. Beside it, Adport keeps a SHA-256 digest of the
seller's immutable eBay user ID, read once at connect time from Identity `getUser`. If
the grant cannot read the user ID, the connection fails. eBay documents no revocation
endpoint, so disconnecting removes the grant from Adport and links to the seller's eBay
account settings.

### Marketplace account deletion

`POST /api/ebay/account-deletion` needs no session. For each notice it:

1. Reads the `X-EBAY-SIGNATURE` header (base64 JSON with `kid` and `signature`).
2. Fetches the public key with Notification API `getPublicKey`
   (`/commerce/notification/v1/public_key/{kid}` on `api.ebay.com`, or
   `api.sandbox.ebay.com` when `EBAY_ENVIRONMENT=sandbox`). The call uses a client
   credentials token with the `https://api.ebay.com/oauth/api_scope` scope.
3. Caches the key by `kid` for one hour.
4. Verifies the ECDSA signature with the digest that eBay returns (SHA-1 today) over
   the JSON payload.

Results:

- An invalid signature or an unknown `kid` is rejected with `412`.
- A verified `MARKETPLACE_ACCOUNT_DELETION` notice deletes every Adport eBay
  connection whose stored digest matches `notification.data.userId`. This includes a
  pending, unsaved authorization. Each deletion uses the same repository path as a
  disconnect and is recorded as a `revoked` audit event (tool `ebay_account_deletion`)
  with only the eBay notification ID.
- Notices for sellers without an Adport connection, which is nearly all of them because
  eBay sends every deletion app-wide, and notices for other topics are acknowledged with
  `204` and change nothing.
- If the key cannot be fetched or the database fails, the endpoint returns `503` or
  `500`. eBay then redelivers the notice.
- Bodies, user identifiers and tokens are never logged.

Connections made before the identity scope existed have no stored digest and cannot be
matched. Reconnect them.

## Tools

| Tool | Kind | Notes |
| --- | --- | --- |
| `ebay_advertising_eligibility` | read | General and Priority status for one marketplace, with the reason and next step when ineligible |
| `ebay_list_campaigns` | read | All campaigns of the marketplace (pages `getCampaigns` with `limit=500` and `offset`, then filters on `marketplaceId`); optional status and funding-model filters |
| `ebay_ads` | read | Promoted listings of one campaign: listing ID, ad rate, status; paged, up to `limit` (max 5,000) |
| `campaign_set_status` (`ebay_set_campaign_status`) | guarded update | `paused` calls `pauseCampaign` on a `RUNNING` campaign; `active` calls `resumeCampaign` on a `PAUSED` one. Other states are refused with the reason |
| `campaign_set_budget` (`ebay_set_budget`) | guarded update | Priority (cost-per-click) campaigns only. `daily_budget` in marketplace currency units, whole cents (for example `55.25`), sent as `{ daily: { amount: { currency, value: "55.25" } } }` |
| `ebay_set_ad_rate` | guarded update | General (cost-per-sale) rules-based campaigns with a `FIXED` ad rate only. Percent of the sale price, 2.0–100.0 with one decimal, sent as `{ adRateStrategy: "FIXED", bidPercentage: "6.5" }` |

The registry exposes the eBay status and budget writes through the shared
`campaign_set_status` and `campaign_set_budget` tools (with `provider: "ebay"`); the
provider-specific names in parentheses are the internal operations. `report`,
`accounts_list` and `campaigns_list` work across providers as usual. The harness pause
action maps to the status operation.

Every write reads the campaign first, checks that it belongs to the selected marketplace,
and goes through the preview → pending operation → apply flow. Previews are local because
these Marketing API calls have no validate-only mode. A daily budget change reports its
`budgetDeltas` in micros with the campaign currency, so the shared budget caps apply. An
ad rate is a percentage of each attributed sale, not a currency amount: it appears as a
field change (`5.0%` → `6.5%`), never as a budget delta. eBay accepts pause, resume and
both updates with an empty response, so Adport re-reads the campaign and returns a
warning if the new value is not visible yet.

Adport rejects daily budget changes under 0.50 in the marketplace currency (eBay error
36167) before calling eBay. eBay also allows only 15 daily budget changes per campaign
per day. Errors keep eBay's numeric `errorId` as `provider_code`; IDs that need seller
action (for example 35077 seller level, 35089 invite-only, 36408 pricing policy) add the
next step to the message.

### No campaign creation

eBay's `createCampaign` request has no initial status field, and `pauseCampaign` acts only
on a campaign that is already running. A created campaign could therefore spend before
Adport pauses it, which breaks the paused-creation rule. Adport does not expose campaign
creation for eBay; create campaigns in Seller Hub and manage them here.

## Reporting semantics

- Reports use `createReportTask` (`reportFormat: TSV_GZIP`, one funding model per task),
  poll `getReportTask` with back-off for up to about 90 seconds until `SUCCESS`, then
  download `getReport` and decompress the `.tsv.gz` file. A `FAILED` task or one still
  pending returns an error with the report task ID. eBay allows 200 report calls per hour
  per seller.
- General campaigns: `CAMPAIGN_PERFORMANCE_SUMMARY_REPORT` with `campaignIds` (batches of
  1,000) and the `campaign_id` and `day` dimensions; metrics `impressions`, `clicks`,
  `ad_fees`, `sales`, `sale_amount`.
- Priority campaigns: `ALL_CAMPAIGN_PERFORMANCE_SUMMARY_REPORT` with the `campaign_id`
  dimension; metrics `cpc_impressions`, `cpc_clicks`, `cpc_ad_fees_listingsite_currency`,
  `cpc_attributed_sales`, `cpc_sale_amount_listingsite_currency`.
- Mapping: ad fees → `spend`, attributed sales → `conversions`, attributed sale amount
  (item, shipping and taxes) → `conversion_value`. CTR, CPC, CPM, CPA and ROAS are derived
  locally and stay absent when the denominator is missing or zero. eBay attributes sales
  within 30 days of a click and reconciles sales and fees for up to 72 hours.
- Currency is the marketplace currency (USD, GBP, EUR, AUD or CAD). Priority amounts use
  the listing-site currency keys. eBay does not label the currency of the General
  `ad_fees` and `sale_amount` columns.
- Days are cut at marketplace-local midnight: `dateFrom`/`dateTo` carry the marketplace's
  UTC offset (for example `2026-11-01T00:00:00-07:00` on `EBAY_US`), and a window that
  ends today stops at the last full minute because eBay rejects future timestamps.
- Levels: `account` sums the campaign rows of each marketplace; `campaign` returns one row
  per campaign with data. Draft and deleted campaigns are skipped. Onsite (`ON_SITE`)
  data only. `ad_group` and `ad` are not supported; use `ebay_ads` for listings.
- Missing values: an empty cell stays absent, never zero. A report with no rows returns no
  rows. Unrecognized headers or values fail with the column names instead of guessing.

## Contract sources

| Area | Source |
| --- | --- |
| Consent request, RuName | [Getting user consent](https://developer.ebay.com/api-docs/static/oauth-consent-request.html), [Getting your redirect_uri value](https://developer.ebay.com/api-docs/static/oauth-redirect-uri.html) |
| Code exchange and refresh | [Authorization code grant](https://developer.ebay.com/api-docs/static/oauth-auth-code-grant-request.html), [Refresh token request](https://developer.ebay.com/api-docs/static/oauth-refresh-token-request.html) |
| Eligibility | [getAdvertisingEligibility](https://developer.ebay.com/api-docs/sell/account/resources/advertising_eligibility/methods/getAdvertisingEligibility), [Promoted Listings eligibility](https://developer.ebay.com/api-docs/sell/static/marketing/pl-verify-eligibility.html), [Account API contract](https://developer.ebay.com/api-docs/master/sell/account/openapi/3/sell_account_v1_oas3.json) |
| Campaigns, ads, budgets, ad rate | [Marketing API contract v1.23.2](https://developer.ebay.com/api-docs/master/sell/marketing/openapi/3/sell_marketing_v1_oas3.json), [CampaignStatusEnum](https://developer.ebay.com/api-docs/sell/marketing/types/pls:CampaignStatusEnum) |
| Reports | [Promoted Listings reporting](https://developer.ebay.com/api-docs/sell/static/marketing/pl-reports.html) |
| Seller identity | [Identity API contract](https://developer.ebay.com/api-docs/master/commerce/identity/openapi/3/commerce_identity_v1_oas3.json) (`getUser`, `apiz` hosts) |
| Account deletion | [Marketplace account deletion](https://developer.ebay.com/marketplace-account-deletion), [Notification API contract](https://developer.ebay.com/api-docs/master/commerce/notification/openapi/3/commerce_notification_v1_oas3.json) (`getPublicKey`), [Event Notification SDK (Java)](https://github.com/eBay/event-notification-java-sdk) for the signature algorithm |

## Verification

Contracts were verified in December 2026 against the official eBay contracts and guides
above. Provider tests mock `fetch` with those shapes and assert the outgoing wire format:
token requests, scopes, the marketplace header, pagination, report task bodies, budget and
ad rate payloads. Live Sandbox verification is pending. The exact column header text of the
downloaded report file is not documented; Adport expects the requested dimension and
metric keys and fails closed otherwise.
