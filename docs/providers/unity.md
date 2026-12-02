# Unity Ads

Provider for Unity Ads user acquisition (Unity Grow, formerly Advertise). It reads
acquisition statistics through the [Advertising Statistics API v2](https://docs.unity.com/en-us/oas-statistics/2.0.0)
and lists and changes campaigns through the [Advertiser Public API](https://docs.unity.com/en-us/oas-unified-platform-advertiser-public/1.0.0).
The CLI, MCP server and Adport Cloud share one set of provider tools.

## Credentials and roles

Unity issues organization-scoped service account keys. An organization owner or
manager creates them in the Unity dashboard:

1. **Settings → API management → Service accounts**, open or create a service account.
2. Under **Keys**, select **+ Add key** and copy the **Key ID** and **Secret key**. The secret is shown once.
3. Copy the numeric **Organization core ID** from **Settings → Organization**.
4. Under **Organization roles**, assign roles in the User Acquisition category:

| Need | Role |
| --- | --- |
| `report`, `unity_report` | **Advertise Stats API Viewer** |
| `unity_list_apps` | Advertise API role for **Apps** |
| `unity_list_campaigns`, `unity_set_campaign_status` | Advertise API role for **Campaigns** |
| `unity_set_budget`, budgets in `unity_list_campaigns` | Advertise API role for **Budgets** |

A key without a role still authenticates, but each request returns HTTP 403. Each
Advertise API role grants one resource, so a missing role fails only the matching
requests. Organizations that Unity has not yet migrated to the unified platform get
`ORGANIZATION_NOT_MIGRATED` from the Advertiser Public API. Reporting still works
for them. [Locate advertiser credentials](https://docs.unity.com/en-us/user-acquisition/getting-started/locate-advertiser-credentials)

Both APIs take the key as HTTP Basic credentials (`Authorization: Basic
base64(<key id>:<secret key>)`) on `https://services.api.unity.com`.

## Connect locally

Securely provide `UNITY_KEY_ID`, `UNITY_SECRET_KEY` and `UNITY_ORGANIZATION_ID` in
your shell environment, then run `adport connect unity`. The command sends one
statistics request and one applications read, prints which of the two capabilities
the key has, and stores the key locally with mode 0600. It fails when the key is
rejected or has neither role. Without stored credentials, the MCP server and CLI
also load the three variables from the environment. `adport disconnect unity`
removes the local copy only. Delete the key in the Unity dashboard to revoke it.

The account ID is the Organization core ID. `accounts_list` returns it without a
request, so `adport doctor` reports a stored key as connected without checking it
against Unity. Run `adport connect unity` again to check a key.

## Connect in Adport Cloud

In **Ad platforms → Unity Ads → Connect**, enter the Organization core ID, the Key
ID and the Secret key. Adport runs the same two checks before it stores the key in
the project's encrypted vault, then asks you to enable the organization. Enabling
it uses one advertising account slot.

## Tools

| Tool | Kind | Notes |
| --- | --- | --- |
| `unity_list_apps` | read | Advertised applications with application ID, store, store ID and platform |
| `unity_list_campaigns` | read | Organization campaigns with status (`paused` → `paused`, otherwise `active`), application, optimization type, force-pause state and budgets in microdollars. Optional `application_id` and `status` filters; follows `limit`/`offset` pagination up to `limit` (max 1000) |
| `unity_report` | read | Raw acquisition statistics (starts, views, clicks, installs, spend, CPI) by up to three of `app`, `campaign`, `country`, `creativePack`, `platform`, `store`; optional campaign, app, country and platform filters; `summary`, `day`, `week` or `month` scale |
| `unity_set_campaign_status` | guarded update | `active` or `paused`; reads the campaign first and PATCHes `paused` on the campaign. Notes when Unity has force-paused the campaign |
| `unity_set_budget` | guarded update | Sets the campaign-level daily budget in microdollars (whole cents) through `PATCH …/campaigns/{id}/budget-cap` with `{ "daily": "<micros>" }`. Reads the current budget for the policy delta |

The shared `campaigns_list`, `campaign_set_status` and `campaign_set_budget` tools
route to these tools. `campaign_set_budget` supports `daily_budget` only; Unity
total campaign budgets are not changed by Adport. Both write tools accept an
optional `application_id`. Without it, Adport finds the campaign in the
organization list first, because campaign paths are scoped to an application.

Every write goes through the preview → pending operation → apply flow. Previews
read the current campaign and send no mutation: Unity has no dry-run endpoint.
Writes compare the receipt with the requested `paused` value or daily budget and
fail with the campaign ID when they differ.

Budget writes are refused for campaigns that use per-country daily budgets
(`dailyLimitType: countryDaily`); change those in the Unity dashboard. A campaign
with an unlimited daily budget has no current value, so the preview reports it as
`unlimited` and the policy treats the change as a new cap. Multi-country daily
limits stay unchanged. Daily budgets reset at midnight UTC, and Unity can
occasionally spend above them. [Budgets](https://docs.unity.com/en-us/user-acquisition/budgets/intro-to-budgets)

## Reporting semantics

- `report` sends one `GET /advertise/stats/v2/organizations/{id}/reports/acquisitions`
  request with `format=json`, `scale=summary` and
  `metrics=starts,views,clicks,installs,spend`. Campaign level adds
  `breakdowns=campaign`. Ad level adds `breakdowns=campaign,creativePack` and
  reports one row per campaign and creative pack, with ID
  `campaign_id/creative_pack_id`. Unity campaigns have no ad groups, so the
  `ad_group` level is refused.
- Days are UTC and `end_date` is inclusive. Adport sends `start` at 00:00 UTC on the
  start date and `end` at 00:00 UTC on the day after the end date, because Unity
  excludes the end timestamp.
- Currency: Unity budgets are in microdollars and its statistics report spend in
  dollars, so rows report USD.
- `impressions` maps to Unity **starts** (ad starts, which Unity also calls
  impressions). `clicks` are call-to-action clicks. `conversions` maps to
  **installs**: users who installed the app after an ad, as attributed by Unity
  Ads. Counts from an MMP can differ.
- `cpa` is cost per install: spend divided by installs. It is absent when spend is
  unavailable or installs are zero. CTR, CPC and CPM are derived the same way, and
  no ratio is reported as zero for a zero denominator.
- HTTP 204 means Unity has no data for the request. At account level this is
  reported as one row with zero spend, starts, clicks and installs; campaign and ad
  levels return no rows.
- `unity_report` returns Unity's rows with `null` for metrics Unity did not
  return, plus the currency, the UTC date range and these definitions.
- Statistics refresh hourly. Pre-install metrics lag about 85 minutes. Unity keeps
  two years of data from 21 May 2024, with hourly data for the last six months.

## Rate limits

- Statistics: 1 request per second and 30 requests per 30 minutes, per
  organization and per IP address. Each `report` or `unity_report` call is one
  request, and connecting uses one. HTTP 429 is not retried; the error says when to
  retry.
- Advertiser Public API: reads 20 per second and 8,000 per hour; updates 1 per
  second and 200 per hour.

## Contract sources

| Area | Source |
| --- | --- |
| Service accounts, keys, roles, Organization core ID | [Locate advertiser credentials](https://docs.unity.com/en-us/user-acquisition/getting-started/locate-advertiser-credentials) |
| Campaigns, applications, budget cap, pause | [Advertiser Public API reference](https://docs.unity.com/en-us/oas-unified-platform-advertiser-public/1.0.0) and [campaign management](https://docs.unity.com/en-us/user-acquisition/management/api-campaign-management) |
| Migration from `/advertise/v1`, rate limits, microdollar budgets | [Advertiser API migration reference](https://docs.unity.com/en-us/monetization/performance-and-analytics/api/manage-api/advertiser-api-migration-reference) |
| Acquisition statistics, metrics, JSON format, Basic auth, rate limits | [Advertising Statistics API v2](https://docs.unity.com/en-us/oas-statistics/2.0.0) and [reporting](https://docs.unity.com/en-us/user-acquisition/performance/api-reporting) |
| Budget types | [Introduction to budgets](https://docs.unity.com/en-us/user-acquisition/budgets/intro-to-budgets) |

## Verification

Request and response shapes were checked against the references above in December
2026. Authentication, campaign discovery, report parsing, and the pause and budget
request shapes are covered by credential-free tests that use Unity's documented
examples. Live reads and writes require a Unity advertiser organization and have not
yet been reconciled with the Unity dashboard.

Campaign creation, bids, targeting, creatives and total campaign budgets are not
covered yet. They remain available in the Unity dashboard and API.
