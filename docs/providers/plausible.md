# Plausible

Plausible Cloud and self-hosted sites use the same two website analytics tools as GA4 and Matomo. The adapter reads site listings, goal definitions and aggregate Stats API queries. It never creates, changes or deletes anything in Plausible. [Website analytics contract and examples](website-analytics.md)

```sh
adport tools run analytics_goals --input '{"provider":"plausible","account_id":"example.com"}'
adport tools run analytics_acquisition_report --input '{"provider":"plausible","account_id":"example.com","start_date":"2026-11-01","end_date":"2026-11-07","goal_ids":["11"],"landing_page":true}'
```

The site ID is the domain you added to Plausible. Goal IDs come from `analytics_goals`.

## Requirements and API key

The Stats API is a Plausible Cloud **Business plan** feature. It is included in the 30-day trial. A team on another plan receives HTTP 402, which Adport reports as a plan error.

Select the team that owns the sites in Plausible. Open **Settings → API Keys**, choose **New API Key → Stats API** and copy the key. Owners, admins, editors and billing members can create keys. Each key reaches only the selected team’s sites, not sites where the creator is a guest. The same key also calls the read-only Sites API endpoints that Adport uses to list sites and goals. Adport never needs a Sites API (provisioning) key.

Plausible shares a team-wide limit of 600 API requests per hour across keys and MCP tool calls. A report page uses three or four requests: the site’s timezone, the visit query and the goal query, plus the goal list when you select `goal_ids`. Adport reports HTTP 429 as a rate-limit error.

[Stats API reference](https://plausible.io/docs/stats-api) · [Sites API reference](https://plausible.io/docs/sites-api)

## Connect in Adport Cloud

In **Analytics & tracking**, choose **Add source → Plausible Analytics** and paste the Stats API key. Leave the instance URL empty for Plausible Cloud. For a self-hosted instance, enter its public HTTPS base URL, for example `https://plausible.example.com`. Adport lists the team’s sites before it stores anything. Choose and enable the sites for the project. Analytics sites do not use advertising account slots.

The key is stored in the encrypted project vault. Reconnecting with a new key for the same instance keeps the site selection. Connecting to a different instance clears it, because site domains are scoped to an instance. Hosted connections require a publicly reachable DNS name and refuse private network addresses. Disconnect removes the project’s copy. Revoke the key in Plausible to invalidate it there.

## Connect locally

Provide the values securely in your shell environment:

- `PLAUSIBLE_API_KEY`: the Stats API key.
- `PLAUSIBLE_URL` (optional): the base URL of a self-hosted instance. The default is `https://plausible.io`. It must use `https` and contain no credentials, query or fragment. A trailing `/` is removed.
- `PLAUSIBLE_SITE_IDS` (optional): comma-separated site domains for an instance without the Sites API.

Run `adport connect plausible`. The command lists the sites (`GET /api/v1/sites`, following the `after` cursor) and then stores the values locally with mode 0600. Without stored credentials, the MCP server and CLI load the environment values. An unusable URL skips Plausible while the other providers still load. `adport doctor` checks the connection. `adport disconnect plausible` removes the local copy only.

Every request sends the key as `Authorization: Bearer`. The key never appears in a URL. Redirects are refused and requests time out after 30 seconds.

### Self-hosted Community Edition

Community Edition serves the Stats API but not the Sites API. Adport then:

- uses `PLAUSIBLE_SITE_IDS` as the site list,
- returns goals that recorded at least one completion during the site’s history, identified by their display names,
- reports `null` for the timezone, and
- reports `null` for revenue because revenue metrics are a Plausible Cloud feature.

Hosted Adport Cloud requires the Sites API to list sites. For a Community Edition instance, use the local CLI or stdio MCP.

## Acquisition data

Each report page runs two Stats API v2 queries (`POST /api/v2/query`) for the inclusive date range in the site’s reporting timezone:

1. `visits` by `visit:utm_source`, `visit:utm_medium` and `visit:utm_campaign`, plus `visit:entry_page` when `landing_page` is set. Rows are sorted by visits and then by each dimension. The query is paged with `pagination.limit` and `offset`.
2. `events` and `total_revenue` by the same dimensions plus `event:goal`. This query has no goal filter, so it reads every goal completion. It is paged in blocks of 10,000 rows.

Adport joins both queries by group. A goal filter on the visit query would also restrict visits to converting sessions, so sessions always cover the whole acquisition group. Goal counts are then added beside the visits.

- **Sessions** are Plausible visits.
- **Conversions** are goal completions, the value Plausible shows as total conversions. For pageview goals, each matching pageview counts. An event that completes two goals counts once for each goal. With `goal_ids`, conversions are the sum of the selected goals and `goal_counts` lists each one. A group without completions reports `0`.
- **Revenue** is the sum of `total_revenue` across all revenue goals in the goal currency (major units). It is `null` with a note when the site has no revenue goals, the plan has no revenue goals, the instance does not support revenue metrics or revenue goals use several currencies. When revenue goals exist but none completed in the range, revenue is `0` and the currency is unresolved.
- **Dimensions** are the raw UTM values from the session entry page. Plausible returns `(not set)` for a missing tag, which Adport turns into `null`. Untagged traffic therefore has `null` source, medium and campaign. Adport does not substitute Plausible’s normalized `visit:source`: Plausible renames tagged sources (for example `utm_source=fb` becomes `Facebook`), which would no longer match the ad platform’s tags. Use Plausible’s Sources report for referrer analysis.
- **Landing pages** are entry page paths without the hostname, as Plausible records them.

The Stats API accepts every combination used here: visit dimensions with each other, with `visit:entry_page`, and with `event:goal` for `events` and the revenue metrics. Imported data, such as a Google Analytics import, is excluded. Plausible notes that visit counts can vary by less than 1% depending on the requested metrics.

Use Plausible’s own dashboard or MCP for realtime activity, custom properties, funnels or configuration.
