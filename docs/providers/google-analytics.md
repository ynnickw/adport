# GA4 and Search Console

Ask your assistant which sources bring visits, conversions and revenue, and how your site performs in Google Search. Both connections only read data.

## Connect

GA4 and Search Console are two separate connections. Neither uses an ad account slot.

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Analytics & tracking** in your project and choose Google Analytics 4 or Google Search Console.
2. **Sign in with Google** and approve read access.
3. **Choose the properties** your project may read, then save.

Repeat the steps to connect the other one.

### Command line

1. **Enable the APIs** in your own Google Cloud project. GA4 needs the Google Analytics Data API and the Google Analytics Admin API. Search Console needs the Google Search Console API.
2. **Create an OAuth client** of type **Desktop app**.
3. **Set the client secret** in your shell as `GA4_CLIENT_SECRET` or `GSC_CLIENT_SECRET`.
4. **Connect** and enter the matching client ID:

   ```sh
   adport connect ga4
   adport connect gsc
   ```

<!-- /tabs -->

## Try it

```prompt
Show GA4 sessions, conversions and revenue by source and campaign for the last seven days.
```

```prompt
Which search queries brought the most clicks to our site last month? Include the average position.
```

```prompt
Check if Google has indexed the page I name.
```

## What you can do

| Tool | What it does |
| --- | --- |
| `analytics_goals` | Lists your GA4 key events |
| `analytics_acquisition_report` | Shows GA4 sessions, conversions and purchase revenue by source, medium and campaign |
| `gsc_search_analytics` | Shows clicks, impressions, CTR and average position by date, query, page, country, device or search appearance |
| `gsc_get_site` | Shows one Search Console property and your access level |
| `gsc_sitemaps` | Shows the status of submitted sitemaps |
| `gsc_inspect_url` | Shows the index status of an address in your property |

Adport cannot change GA4 settings, submit sitemaps or ask Google to index a page. To change tags, use [Google Tag Manager](google-tag-manager.md).

## Read the reports

| Topic | GA4 | Search Console |
| --- | --- | --- |
| Dates | The property's reporting time zone | Pacific Time |
| Covers | All sources of website traffic | Only organic Google Search |
| Completeness | See [website analytics](website-analytics.md) | Top rows, not every query |

- **Search Console** may leave out anonymized queries. CTR is a fraction, and position is an average.
- **The newest days** are included, but Google can still change them for a few days. The result has a note when that is the case, and `first_incomplete_date` when you split by date.
- **URL inspection** shows Google's stored view of a page. It does not request indexing.

[Website analytics](website-analytics.md) has examples, the comparison with ad spend, and the move from the earlier GA4 tools.

## Technical details

<!-- accordion -->

### Permissions and disconnecting

GA4 requests only `https://www.googleapis.com/auth/analytics.readonly`. Search Console requests only `https://www.googleapis.com/auth/webmasters.readonly`. Adport Cloud stores the credentials encrypted for each project.

Disconnecting removes the access from Adport. To revoke it at Google, use your Google account settings. Adport does not do this for you, because it can affect other Google services you connected.

### Availability in Adport Cloud

GA4 is available to all Cloud projects, because Google verified Adport's application for the read-only Analytics scope. Search Console is available too, and its read-only scope is not classed as sensitive. This approval does not cover Google Ads, Tag Manager or other Analytics scopes.

### Credentials from the environment

Without a stored connection, the CLI and MCP server read a complete set of three variables:

| Source | Variables |
| --- | --- |
| GA4 | `GA4_CLIENT_ID`, `GA4_CLIENT_SECRET`, `GA4_REFRESH_TOKEN` |
| Search Console | `GSC_CLIENT_ID`, `GSC_CLIENT_SECRET`, `GSC_REFRESH_TOKEN` |

See [the analytics package](../../packages/analytics/README.md). To set up Google for your own hosted installation, see [platform sign-in](cloud-onboarding.md#google-analytics-4-and-search-console).

<!-- /accordion -->
