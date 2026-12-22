# Amazon Ads

Provider for Amazon Ads **Sponsored Products** through the service-specific Amazon Ads API
(Sponsored Products v3 and reporting v3). The CLI, MCP server and Adport Cloud share
one set of provider tools.

Each Amazon Ads **profile** is one advertiser account in one marketplace (for example
Acme in the US and Acme in Germany are two profiles). Adport uses the profile ID as
the account ID and sends it as the `Amazon-Advertising-API-Scope` header on every call.

## Partner access

The Amazon Ads API requires an approved Login with Amazon (LwA) security profile.
Third-party tools apply through the Amazon Ads Partner Network; advertisers with direct
API access can use their own approved app.
[Apply for access](https://advertising.amazon.com/API/docs/en-us/guides/onboarding/apply-for-access)
Amazon's [test accounts](https://advertising.amazon.com/API/docs/en-us/guides/account-management/test-accounts/overview)
accept campaign changes without ad delivery or spend, and return reports without rows.

Adport Cloud's hosted Amazon application is not available until Amazon approves it. Until
then Cloud does not offer the connection or its tools; connect locally with your own
approved app.

## Connect in Adport Cloud

When enabled for the project, choose **Ad platforms → Amazon Ads → Connect**, sign in
with Login with Amazon and approve `advertising::campaign_management`. Adport discovers
the seller and vendor profiles on the NA, EU and FE API hosts and asks you to enable the
advertiser and marketplace profiles you want. Each enabled profile uses one advertising
account slot.

The callback is `/api/oauth/amazon/callback`. Operators configure `AMAZON_ADS_CLIENT_ID`,
`AMAZON_ADS_CLIENT_SECRET`, `AMAZON_ADS_OAUTH_ENABLED=true` and, optionally,
`AMAZON_ADS_OAUTH_REGION` (`na`, `eu` or `fe`, default `na`) for the consent host.
Login with Amazon tokens are valid in every region. Disconnecting removes the stored
grant; revoke Adport at [Amazon's app permissions page](https://www.amazon.com/ap/adam).

## Connect locally

1. In your LwA security profile, add an HTTPS **Allowed Return URL** under Web Settings.
   Login with Amazon requires HTTPS, so the local flow does not use a loopback listener.
2. Securely set `AMAZON_ADS_CLIENT_SECRET` in your shell environment.
3. Run `adport connect amazon`, enter the client ID, the consent region (`na`, `eu`, `fe`)
   and the exact return URL. Approve access in the browser, then paste the full URL you
   were redirected to. Adport checks the one-time `state`, exchanges the code within
   Amazon's five-minute window, lists your profiles, and stores the grant with mode 0600.

To import a refresh token you already have (for example from the official Postman
collection), set `AMAZON_ADS_CLIENT_ID`, `AMAZON_ADS_CLIENT_SECRET` and
`AMAZON_ADS_REFRESH_TOKEN` before running `adport connect amazon`. Without stored
credentials, the MCP server and CLI also load these variables. `AMAZON_ADS_REGIONS`
(for example `na,eu`) limits profile discovery to some regional hosts.

`adport disconnect amazon` removes the local copy only.

Refresh tokens issued on or after July 30, 2026 expire 365 days after advertiser consent.
A revoked or expired grant returns `invalid_grant`; Adport reports it as a reconnect
error instead of retrying.

## Tools

| Tool | Kind | Notes |
| --- | --- | --- |
| `amazon_list_campaigns` | read | Sponsored Products campaigns with state, targeting type, daily budget and bidding strategy, plus the advertiser, marketplace and currency of the profile; optional `states` filter |
| `amazon_ad_groups` | read | Ad groups with state and default bid; optional `campaign_id` |
| `amazon_ads` | read | Product ads with advertised ASIN or SKU; optional `campaign_id` or `ad_group_id` |
| `amazon_targeting` | read | One `type` per call: `keywords`, `targets` (product, category and automatic), or negative keywords and products at campaign or ad group level |
| `amazon_report` | read | `campaigns`, `advertised_products`, `search_terms` or `targeting` for up to 31 days, `SUMMARY` or `DAILY`, with a stated click attribution window (`1d`, `7d`, `14d`, `30d`). `SUMMARY` rows are sorted by cost. Returns `report_id` while Amazon is still generating; call again with `report_id` to resume |
| `amazon_set_campaign_status`, `amazon_set_ad_group_status`, `amazon_set_ad_status` | guarded update | `ENABLED` or `PAUSED`; archived entities are refused |
| `amazon_set_targeting_status` | guarded update | Up to 100 keywords or targets |
| `amazon_set_budget` | guarded update | Daily budget in account currency units; reads the current budget, reports the delta in micros |
| `amazon_set_ad_group_bid` | guarded update | Default bid, used by keywords and targets without their own bid |
| `amazon_set_targeting_bids` | guarded update | Up to 100 keyword or target bids; each is reported as a micros delta |
| `amazon_create_campaign` | guarded create | Manual or automatic targeting, daily budget, optional dates; starts `PAUSED` |
| `amazon_create_ad_group` | guarded create | Name and default bid; starts `PAUSED` |
| `amazon_create_ad` | guarded create | One SKU (sellers) or ASIN (vendors and authors); starts `PAUSED` |
| `amazon_add_keywords`, `amazon_add_targets` | guarded create | Up to 100 per call in a manual campaign; start `PAUSED` |
| `amazon_add_negatives` | guarded create | Up to 100 negative keywords, or ASINs and brands, on a campaign or ad group; start `ENABLED` because they only exclude traffic |
| `amazon_remove_negatives` | guarded remove | Archives negatives permanently |

The shared `campaigns_list`, `campaign_set_status` and `campaign_set_budget` tools route
to the native tools. `report` and `accounts_list` work across providers as usual.

Every change uses the preview → pending operation → apply flow. Previews are local
(Sponsored Products v3 has no validate-only mode) and show the advertiser, marketplace,
profile, target and the current and proposed values. Under the default policy a creation
that asks for `ENABLED` is coerced to `PAUSED`, and the preview says so. Budgets and bids
count against the policy caps, including a first bid on a keyword that inherited the ad
group default.

Updates use `PUT`, creations `POST` and removals `POST /delete`, all with
`Prefer: return=representation`. Amazon answers with a 207 multi-status body; Adport
settles every item against the request order. When Amazon rejects everything, the call
fails with its reason. When it rejects some items, the applied ones are reported with a
warning and the rejected ones are listed in the result and audit log. A mutation is never
retried; if its outcome is unknown the error says to read the current state first.

Not covered: Sponsored Brands, Sponsored Display, Amazon DSP, placement bid adjustments,
bidding rules, portfolios and archiving campaigns, ad groups, ads or keywords. Budgets of
marketplaces inside a global campaign with automatic allocation are refused, as Amazon
only accepts changes on the global campaign.

## Reporting semantics

- Reports use `POST /reporting/reports` with `spCampaigns` (`groupBy` `campaign`, or
  `campaign` and `adGroup`), `spAdvertisedProduct` (`advertiser`), `spSearchTerm`
  (`searchTerm`) and `spTargeting` (`targeting`), format `GZIP_JSON`. Adport polls the status with backoff for up to 90 seconds, then
  downloads the gzipped JSON from the pre-signed S3 URL without Amazon credentials.
- `spend` is `cost`, `conversions` is `purchases7d` and `conversion_value` is `sales7d`:
  the normalized `report` uses 7-day click attribution for every profile. Use
  `amazon_report` with `attribution_window` for 1, 14 or 30 days.
- Amounts are in the profile currency (`campaignBudgetCurrencyCode`), never converted.
- `null` values are unavailable and stay absent; zero stays zero. Ratios are omitted when
  their denominator is zero.
- A completed report without rows means no Sponsored Products activity in the period:
  campaign rows are empty and account totals are zero.
- One report covers at most 31 days. Amazon retains 95 days of data, 65 days for search
  terms, which list only queries with at least one click. Report dates are in the profile
  time zone.
- If Amazon is still generating, `report` fails with the `report_id`; `amazon_report`
  resumes it. A duplicate request (HTTP 425) resumes the report already in progress.
- **Reporting v3 stops delivering data on 2027-06-30**
  ([deprecations](https://advertising.amazon.com/API/docs/en-us/release-notes/deprecations)).
  Reports must move to `POST /adsApi/v1/create/reports` before then.

## API behavior

- Regional hosts: `advertising-api.amazon.com` (NA), `advertising-api-eu.amazon.com` (EU),
  `advertising-api-fe.amazon.com` (FE). `GET /v2/profiles` returns only the profiles of
  the host's region; Adport queries each host and routes calls to the profile's region.
- Headers: `Amazon-Advertising-API-ClientId`, `Authorization: Bearer`, and
  `Amazon-Advertising-API-Scope` (profile ID). Sponsored Products calls use versioned
  media types such as `application/vnd.spCampaign.v3+json`.
- Lists use `POST /sp/{entity}/list` with `nextToken` pagination.
- Profile, campaign and other entity IDs are 64-bit integers in some responses; Adport keeps
  them as exact strings.
- Reads and report requests are attempted up to three times on HTTP 429 and 5xx, honouring
  `Retry-After` up to 20 seconds. Longer delays are returned in the error.
- `GET /v2/profiles` returns the profiles the signed-in user can edit. Users with view-only
  access see no profiles.
- The unified Amazon Ads API (`/adsApi/v1`, scoped by `Amazon-Ads-AccountId`) is not used
  yet. The client documents how its operations map to the v3 paths.

## Contract sources

| Area | Source |
| --- | --- |
| Consent, token exchange and refresh | [Authorization grants](https://advertising.amazon.com/API/docs/en-us/guides/account-management/authorization/authorization-grants), [Refresh tokens](https://advertising.amazon.com/API/docs/en-us/guides/account-management/authorization/refresh-tokens) |
| Profiles and regions | [Profiles](https://advertising.amazon.com/API/docs/en-us/guides/account-management/authorization/profiles), [API overview](https://advertising.amazon.com/API/docs/en-us/reference/api-overview) |
| Campaigns, ad groups, product ads, keywords, targets, negatives | [Sponsored Products 3.0](https://advertising.amazon.com/API/docs/en-us/sponsored-products/3-0/openapi/prod) |
| Reports | [Reporting v3](https://advertising.amazon.com/API/docs/en-us/guides/reporting/v3/get-started), [Campaign reports](https://advertising.amazon.com/API/docs/en-us/guides/reporting/v3/report-types/campaign), [Advertised product](https://advertising.amazon.com/API/docs/en-us/guides/reporting/v3/report-types/advertised-product), [Search term](https://advertising.amazon.com/API/docs/en-us/guides/reporting/v3/report-types/search-term) and [Targeting reports](https://advertising.amazon.com/API/docs/en-us/guides/reporting/v3/report-types/targeting) |
| Limits and throttling | [Limits](https://advertising.amazon.com/API/docs/en-us/reference/concepts/limits), [Rate limiting](https://advertising.amazon.com/API/docs/en-us/reference/concepts/rate-limiting) |
| Requests and examples | [Official Postman collections](https://github.com/amzn/ads-advanced-tools-docs/tree/main/postman) |

## Verification

Nothing here has run against the live Amazon Ads API yet. Wire-contract tests cover consent
and token requests, profile discovery and scoping, regional hosts, media types, pagination,
every mutation body, report requests, polling, gzip download, monetary conversions, retries
and 207 settlement, using shapes from Amazon's published OpenAPI documents and guides
(checked 2026-12-22). Live verification follows Amazon's approval.
