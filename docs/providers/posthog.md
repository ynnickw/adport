# PostHog

Ask your assistant which sources and campaigns bring sessions, conversions and revenue to your PostHog project. Adport only reads data. It never sends events or changes PostHog settings.

## Connect

<!-- tabs -->

### Adport Cloud

This works with PostHog Cloud in the US and EU. For self-hosted PostHog, use the command line.

1. **Open Accounts → Analytics & tracking**, choose **Add source → PostHog**, then **US Cloud** or **EU Cloud**.
2. **Sign in to PostHog,** choose the projects Adport may read, and approve read access.
3. **Enable the projects** for assistants in Adport. They do not use ad account slots.

Disconnecting revokes the access at PostHog, unless another connection may use the same login, and removes the credentials from Adport. If you reconnect in the other region, choose your projects again.

### Command line

1. **Create a personal API key** in PostHog under **Settings → Personal API keys**. Limit it to your project and these read scopes: `project:read`, `action:read`, `event_definition:read` and `query:read`.
2. **Set three values** in your shell environment:

   | Variable | Value |
   | --- | --- |
   | `POSTHOG_HOST` | `us`, `eu` or the `https` address of your own PostHog |
   | `POSTHOG_PERSONAL_API_KEY` | The personal API key |
   | `POSTHOG_PROJECT_ID` | The numeric project ID, or several separated by commas |

3. **Connect.** Adport reads each project once, then saves the values on your machine:

   ```sh
   adport connect posthog
   ```

`adport doctor` checks the connection. `adport disconnect posthog` removes only the local copy, so delete the key in PostHog too.

<!-- /tabs -->

## Try it

```prompt
Show PostHog sessions and conversions by source and campaign for the last seven days.
```

```prompt
List the conversion goals of my PostHog project. Then compare sign-ups by landing page for last month.
```

## What you can do

| Tool | What it does |
| --- | --- |
| `analytics_goals` | Lists saved conversion goals, Actions and custom events |
| `analytics_acquisition_report` | Shows sessions, conversions and revenue by source, medium and campaign, and by landing page if you ask for it |

GA4 and Matomo use the same two tools. [Website analytics](website-analytics.md) has examples and explains how to compare the numbers with ad spend. For funnels, paths, session replay or your own queries, use PostHog's own MCP server or SQL editor.

## Goals

| Goal | What is listed |
| --- | --- |
| Saved conversion goals | Marketing analytics goals of the project, if they use total counting and have no extra property filters. Goals from a data warehouse table are left out |
| Actions | All except deleted ones. The ID looks like `action:42` |
| Custom events | Events without the `$` prefix, except hidden ones. Up to 5,000 definitions. The ID looks like `event:trial_started` |

PostHog does not store the conversion goal you pick on the web analytics dashboard. Define it as an Action or a custom event instead.

- **Every matching event counts** as one conversion.
- **If you select goals,** `conversions` counts events that match any of them, and `goal_counts` shows each goal. An event that matches two goals counts once in `conversions` and once for each goal.
- **If you select none,** Adport uses the saved conversion goals. A note says if some of them were left out. If there are none, `conversions` is `null` and a note asks you to select goals.

## Read the reports

- **Sessions** that started in the date range are counted, by the UTM tags of their first page.
- **Conversions** are credited to the session in which they happened. If it started before the date range, its row can show zero sessions.
- **Conversions without a session** appear in the last row, with `null` sessions. These are usually server-side events sent without `$session_id`.
- **Dates** are whole days in the project's time zone. The end date is included.
- **A report can have up to 10,000 groups.** Shorten the date range or leave out landing pages if you reach the limit.

### Revenue

Revenue comes only from the events set up in PostHog's revenue analytics, in the project's base currency. It covers all events in a row, even if you select goals. Revenue from data warehouse sources such as Stripe is not included.

Adport never converts currencies. The report has no revenue, and a note says why, if:

- no revenue events are set up
- an event has a fixed currency other than the base currency
- an event has no revenue property or currency

If only some events in a row have another currency, revenue is `null` for that row.

## Technical details

<!-- accordion -->

### Connection rules

- **`POSTHOG_HOST`:** `us.i.posthog.com` and `eu.i.posthog.com` are changed to their API hosts. Other `*.posthog.com` hosts are rejected.
- **Projects:** Adport reads only the projects you list, even if the key can see more. If PostHog deletes one or refuses access to it, it stays in the account list as `(details unavailable)` and the others keep working. To remove it, change `POSTHOG_PROJECT_ID` and connect again.
- **Unusable values,** such as an `http` host or a missing project ID, skip PostHog. Other platforms still load.
- **Stored credentials** have file mode `0600`. Without them, the CLI and MCP server read the three variables.

### Sign-in from Adport Cloud

Adport requests the same four read scopes and asks PostHog to limit access to your chosen projects (`required_access_level=project`). It refuses reads for any other project before it sends a request.

Adport is a public client that uses PKCE and has no client secret. Its client data is at `/oauth/clients/posthog` on the Adport Cloud host.

Adport renews access based on the `expires_in` that PostHog returns. Access tokens are currently valid for seven days. If PostHog returns a new refresh token, Adport replaces the stored one in the encrypted project vault.

### Tool access

The Standard, Reporting and Full profiles include both tools when PostHog is selected. Use `capabilities_list` with provider `posthog` to check access.

### Examples

```sh
adport tools run analytics_goals --input '{"provider":"posthog","account_id":"12345"}'
adport tools run analytics_acquisition_report --input '{"provider":"posthog","account_id":"12345","start_date":"2026-11-01","end_date":"2026-11-07","goal_ids":["action:42","event:trial_started"]}'
```

### Report query

Each report is one HogQL query to `POST /api/projects/<id>/query/`. Your input travels only as `values` placeholders and is never put into the query text. The query has no `OFFSET`.

- **Sessions** come from the `sessions` table, grouped by `$entry_utm_source`, `$entry_utm_medium` and `$entry_utm_campaign`. With `landing_page`, `$entry_pathname` is added. Empty values become `null`, and groups without conversions stay.
- **An untagged session row** has `null` dimensions but a number of sessions. The row for conversions without a session has `null` for both.
- **Actions** match through their own definition (`matchesAction`). The counting rule is `per_event`. Saved goals come from `marketing_analytics_config.conversion_goals`.
- **Dates** use `toTimeZone(…, project timezone)` for session starts and events.
- **Pages:** `next_cursor` carries the row offset, and groups are sorted by dimensions. Each page runs the query again.

### Revenue settings

Revenue events come from `revenue_analytics_config.events`. If `currencyAwareDecimal` is set, amounts in minor units are divided by the currency's factor. When there is no revenue for the whole report, `currency` is `null` too and the revenue basis is `Unavailable`.

### PostHog limits

The Query API allows about 2,400 queries per hour. Personal API keys also have an hourly byte budget, and a query stops at PostHog's execution limit. A `429` means a rate limit or a used-up budget.

Requests use `Authorization: Bearer`, refuse redirects and go to `<host>/api/projects/<project_id>/…`. Adport follows `next` links only for the same project and resource. Error texts from PostHog are classified but not shown.

PostHog references: [Query API](https://posthog.com/docs/api/queries), [Sessions](https://posthog.com/docs/data/sessions), [OAuth](https://posthog.com/docs/api/oauth).

<!-- /accordion -->
