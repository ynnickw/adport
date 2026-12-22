# Website analytics reports

See which sources and campaigns bring sessions, conversions and revenue to your website. Two read-only tools work the same way for GA4, Matomo and PostHog.

## The two tools

| Tool | What it returns |
| --- | --- |
| `analytics_goals` | The conversion goals of a site, with IDs, names and, when available, how they are counted |
| `analytics_acquisition_report` | Sessions, conversions and revenue for each source, medium and campaign. Set `landing_page` to add the first page of the session |

First connect [GA4](google-analytics.md), [Matomo](matomo.md) or [PostHog](posthog.md). Your assistant finds the project and the enabled site with `projects_list` and `accounts_list`.

```prompt
Compare sessions, conversions and revenue by campaign for the last seven days.
List my goals first and ask me which ones to count.
```

## Run a report

```sh
adport tools run analytics_goals --input '{"provider":"matomo","account_id":"1"}'
adport tools run analytics_acquisition_report --input '{"provider":"matomo","account_id":"1","start_date":"2026-11-01","end_date":"2026-11-07","goal_ids":["4"],"landing_page":true}'
```

Replace the site and goal IDs with your own:

| Source | `provider` | `account_id` | Goal IDs |
| --- | --- | --- | --- |
| GA4 | `ga4` | The property ID | From `analytics_goals` |
| Matomo | `matomo` | The site ID | From `analytics_goals`, such as `4` |
| PostHog | `posthog` | The project ID | Such as `action:42` or `event:trial_started` |

For more rows, pass `next_cursor` as `cursor` and keep the other inputs the same.

## Read the result

- **Dates** are in the site's reporting time zone. The end date is included.
- **Selecting goals** changes only the conversions, and adds `goal_counts` for each goal ID. Sessions and revenue still cover the whole row.
- **Revenue** is in whole units of the returned currency.
- **`null`** means that a value is unknown or not available. Zero is a real count or amount.

Each result says how its numbers were counted and what the source cannot provide:

| Source | Sessions and conversions | Revenue |
| --- | --- | --- |
| GA4 | Session source and key events | Purchases after refunds |
| Matomo | Campaign archives and Matomo's own conversion attribution | Orders for ecommerce sites. Goal revenue for others |
| PostHog | UTM tags of the first page. Every matching goal event counts. Conversions without a session are in the last row, with `null` sessions | Only from revenue events set up in PostHog, in the base currency |

## Compare with ad spend

1. **Run the ad `report`** for the same project and dates.
2. **Match the campaigns** by a tagging rule you have checked, or by a list that maps them.
3. **Add up landing pages** to campaign level before you join the spend.
4. **Keep rows without a match** visible.
5. **Check the time zone and currency** of both reports.

> [!NOTE]
> Your website and an ad platform can credit the same conversion to different campaigns.

## Migration

The earlier GA4 tools for properties, free reports, metadata and realtime data have been removed. If you saved requests that use `ga4_report`, replace them with `analytics_acquisition_report`, and use `analytics_goals` to choose the events.

For free exploration, realtime data and settings, use the analytics platform's own MCP server. Search Console and Google Tag Manager keep their own tools.

## Implementing an adapter

This section is for developers who add another analytics source.

1. **Implement `AcquisitionAnalytics`** and expose it as `AdProvider.acquisitionAnalytics`. Keep sign-in, queries and response parsing in the provider package. Return an empty list of provider-specific tools, because the registry registers the two shared tools once.
2. **Register the source.** Add its ID to `ANALYTICS_PROVIDERS`, and wire the connection and the enabled sites into the local and hosted runtimes. Use the existing helpers for project selection, vault and account scope. Add it to the CLI, MCP and Cloud platform directories as needed.
3. **Test the exact requests** against the platform's documented API, with the cases below.
4. **Run both tools on a real site** or test installation. Compare sessions, selected goals and revenue with the platform's own totals. If the platform cannot group the data as requested, say so in the result.

| Test | Cases |
| --- | --- |
| Goals and sessions | Two sites with overlapping goal IDs, a session without conversion, landing pages |
| Missing data | Partial tags, empty dates, real zero revenue, disabled dimensions |
| Long results | Pagination |
| Isolation | Selecting one provider or project prevents every read of the other, even if both use the same numeric site ID |

A system that only checks the quality of datasets does not meet this contract.
