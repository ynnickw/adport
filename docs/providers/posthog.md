# PostHog

PostHog Cloud (US or EU) and self-hosted projects use the same two website analytics tools as GA4 and Matomo. The adapter reads project settings, Actions, event definitions and aggregate HogQL results with read-only scopes. It never captures events or changes PostHog configuration. [Website analytics contract and examples](website-analytics.md)

## Connect in Adport Cloud

In **Analytics & tracking**, choose **Add source → PostHog**, pick the **US Cloud** or **EU Cloud** region and continue to PostHog. Sign in, choose the projects Adport may read and approve read access. Adport then shows the granted projects so you can enable them for assistants. Analytics projects do not consume advertising account slots.

Adport requests `project:read`, `action:read`, `event_definition:read` and `query:read`, and asks PostHog to limit the grant to the projects you choose (`required_access_level=project`). The token PostHog returns lists those projects, and Adport refuses reads for every other project ID before it sends a request. Adport is registered with PostHog as a public client through a client ID metadata document at `/oauth/clients/posthog` on the Adport Cloud host. It uses PKCE and has no client secret. Adport schedules renewal from the `expires_in` PostHog returns; PostHog Cloud currently issues access tokens valid for seven days. When PostHog returns a new refresh token, Adport replaces the stored one; otherwise it keeps the current one. The latest pair is kept in the encrypted project vault.

Project IDs belong to a region. Reconnecting in the other region clears the previous project selection. Disconnect revokes both tokens at PostHog and removes the project's credentials. Self-hosted PostHog instances use the local CLI or stdio MCP.

The Standard, Reporting and Full profiles include both shared read tools when PostHog is selected. Use `capabilities_list` with provider `posthog` to check access.

## Connect locally

Create a personal API key in PostHog under **Settings → Personal API keys**. Limit it to the project and grant only these read scopes: `project:read`, `action:read`, `event_definition:read` and `query:read`. Then provide these values securely in your shell environment:

- `POSTHOG_HOST`: `us`, `eu` or the https base URL of a self-hosted instance. The ingestion hosts `us.i.posthog.com` and `eu.i.posthog.com` map to their API hosts. Other `*.posthog.com` hosts are rejected.
- `POSTHOG_PERSONAL_API_KEY`: the personal API key.
- `POSTHOG_PROJECT_ID`: the numeric project ID, or several separated by commas. Adport reads only these projects even when the key can see more.

Run `adport connect posthog`. The command reads each selected project once, then stores the normalized host, key and project IDs locally with mode 0600. Without stored credentials, the MCP server and CLI load the environment values. Unusable values, such as an `http` host or a missing project ID, cause PostHog to be skipped while other providers still load. `adport doctor` checks the connection. `adport disconnect posthog` removes only the local copy, so delete the key in PostHog to revoke it.

Every request uses `Authorization: Bearer`, refuses redirects and goes to `<host>/api/projects/<project_id>/…`. Pagination follows only `next` links for the same project and resource. Error bodies are classified but never echoed.

```sh
adport tools run analytics_goals --input '{"provider":"posthog","account_id":"12345"}'
adport tools run analytics_acquisition_report --input '{"provider":"posthog","account_id":"12345","start_date":"2026-11-01","end_date":"2026-11-07","goal_ids":["action:42","event:trial_started"]}'
```

## Goals

`analytics_goals` lists three kinds of goal:

- **Saved conversion goals.** These are the marketing analytics conversion goals stored on the project (`marketing_analytics_config.conversion_goals`). Adport lists an Action or event goal only when it has no extra property filters and uses total counting. Goals backed by a data warehouse table are left out.
- **Actions.** Deleted Actions are excluded.
- **Custom events.** These are event definitions without the `$` prefix. Hidden definitions are excluded, and Adport reads up to 5,000 definitions.

Goal IDs are stable: `action:<id>` for an Action and `event:<name>` for an event. PostHog web analytics conversion goals are chosen on the dashboard and are not stored, so define the conversion as an Action or custom event.

Counting rule (`per_event`): each event that matches a goal and is dated in the range counts as one conversion. An Action matches events through its own definition (`matchesAction`). With `goal_ids`, `conversions` counts events that match any selected goal, and `goal_counts` gives the count per goal. An event that matches two selected goals counts once in `conversions` and once in each goal count. Without `goal_ids`, `conversions` uses the saved conversion goals. If the project has none, `conversions` is `null` and a note asks you to select goals.

## Acquisition data

Adport sends a single HogQL query to `POST /api/projects/<id>/query/`. Dates, event names, Action IDs, property names and the timezone travel only as `values` placeholders. User input is never interpolated into HogQL. The query contains no `OFFSET`.

- **Sessions** come from the `sessions` table, counting sessions that started in the range. They are grouped by `$entry_utm_source`, `$entry_utm_medium` and `$entry_utm_campaign`, plus `$entry_pathname` when `landing_page` is set. Empty values are reported as `null`. Groups with zero conversions are kept.
- **Conversions** are goal events dated in the range. Each is credited to the entry UTM values of the session it occurred in, through the events-to-sessions join. A conversion whose session started before the range still counts in its session's group, so that group may show zero sessions.
- **Unattributed conversions** have no linked session, typically server-side events sent without `$session_id`. They appear as the last row, with `null` dimensions and `null` sessions. An untagged session row has `null` dimensions but a numeric session count.
- **Dates** are inclusive calendar days in the project timezone, applied with `toTimeZone(…, project timezone)` to both session starts and event timestamps.
- **Pagination.** Groups are sorted by dimensions, and `next_cursor` carries the row offset. A report can have at most 10,000 groups; shorten the range or omit `landing_page` if PostHog returns more.

## Revenue

Revenue comes only from PostHog revenue analytics events (`revenue_analytics_config.events`) and is reported in the project's revenue base currency. Each configured event contributes the sum of its revenue property. When `currencyAwareDecimal` is set, amounts in minor units are divided by the currency's minor-unit factor. Events whose currency property differs from the base currency make that row's revenue `null`, and a note explains why, because Adport never converts currencies. Revenue covers all events in the group and is not filtered by `goal_ids`.

Revenue and `currency` are `null`, with an explicit note and an `Unavailable` revenue basis, in these cases:

- No revenue events are configured.
- An event has a fixed currency other than the base currency.
- An event lacks a revenue property or currency.

Revenue from data warehouse sources such as Stripe is not included.

## Limits

The Query API allows about 2,400 queries per hour, and queries with personal API keys also draw on an hourly byte budget. A query stops after PostHog's execution limit. Each acquisition report is one query, and each page of a report runs the query again. A `429` reports a rate limit or an exhausted budget. Use PostHog's own MCP or SQL editor for exploratory analysis, funnels, paths or session replay. [Query API](https://posthog.com/docs/api/queries) · [Sessions](https://posthog.com/docs/data/sessions) · [OAuth](https://posthog.com/docs/api/oauth)
