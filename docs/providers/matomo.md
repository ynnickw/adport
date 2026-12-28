# Matomo

Ask your assistant which sources and campaigns bring visits, conversions and revenue to your Matomo site. Adport works with Matomo Cloud and self-hosted Matomo, and only reads data.

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Analytics & tracking**, choose **Add source → Matomo** and enter the address of your Matomo.
2. **Sign in to Matomo** and approve read access.
3. **Choose the sites** and enable them for assistants. Sites do not use ad account slots.

Your Matomo must have a public HTTPS domain. For Matomo on a private network, use the command line on that network.

> [!NOTE]
> Sign-in needs a one-time setup by your Matomo administrator, described below. Without it, choose **Auth token** and paste a token with view access.

### Command line

1. **Create a token** in Matomo, as described below.
2. **Set two values** in your shell environment:

   | Variable | Value |
   | --- | --- |
   | `MATOMO_URL` | The address of your Matomo, for example `https://example.matomo.cloud` or `https://analytics.example.com/matomo` |
   | `MATOMO_TOKEN_AUTH` | The auth token |

3. **Connect.** Adport lists the sites the token can view, then saves the address and token on your machine:

   ```sh
   adport connect matomo
   ```

`adport doctor` checks the connection. `adport disconnect matomo` removes only the local copy, so delete the token in Matomo too.

<!-- /tabs -->

## Try it

```prompt
Show Matomo sessions, conversions and revenue by source and campaign for the last seven days.
```

```prompt
List the goals of my Matomo site. Then show which landing pages brought the most sign-ups last month.
```

## What you can do

| Tool | What it does |
| --- | --- |
| `analytics_goals` | Lists the goals of your site |
| `analytics_acquisition_report` | Shows sessions, conversions and revenue by source, medium and campaign, and by landing page if you ask for it |

GA4 and PostHog use the same two tools. [Website analytics](website-analytics.md) has examples and explains how to compare the numbers with ad spend. For visitor analysis, realtime data, other reports or settings, use Matomo's own MCP server.

## Prepare Matomo

### Create a token

1. **Open Administration → Personal → Security → Auth tokens** in Matomo.
2. **Create a token** for a user with **view** access to the sites. We recommend a separate view-only user, so the token cannot change anything.
3. **Restrict the token to POST requests** if Matomo offers it. Adport always sends it that way.

### Allow sign-in from Adport Cloud

An administrator does this once for each Matomo installation:

1. **Install the Matomo OAuth 2.0 plugin.**
2. **Create a confidential client** with authorization code, refresh tokens and the `matomo:read` scope.
3. **Enter the callback address** exactly as Adport shows it under **Set up this instance for the first time**.
4. **Enter the client ID and secret** in Adport during setup.

A reverse proxy in front of Matomo must forward the Authorization header. See Matomo's [OAuth setup](https://developer.matomo.org/guides/oauth2/authorization-code).

### Track campaigns

Enable the free [Marketing Campaigns Reporting](https://github.com/matomo-org/plugin-MarketingCampaignsReporting) plugin before you collect campaign traffic. It stores source and medium together. Without it, Matomo can report only campaign names and goals.

If source or medium tags are missing or unclear, Adport keeps the counts and marks the source or medium as unresolved. It never guesses campaign rows from separate totals.

## Technical details

<!-- accordion -->

### Connection rules

- **`MATOMO_URL`** must use `https` and contain no login, query or fragment. A trailing `/` or `/index.php` is removed.
- **If the address is unusable,** Matomo is skipped and `adport doctor` shows it as not connected. Other platforms still load. `adport connect matomo` shows the error.
- **Stored credentials** have file mode `0600`. Without them, the CLI and MCP server read the two variables. Sites come from `SitesManager.getSitesWithAtLeastViewAccess`.
- **In Adport Cloud,** a different Matomo address clears the selected sites, because each installation has its own site IDs. Disconnecting removes the credentials from Adport. Revoke the token in Matomo.
- **Operators** of their own installation can preset OAuth clients in `MATOMO_OAUTH_APPLICATIONS`.

### Tool access

The Standard, Reporting and Full profiles include both tools when Matomo is selected. Use `capabilities_list` with provider `matomo` to check access.

### Requests

Every request is `POST <base>/index.php` with `module=API` and `format=JSON`. OAuth uses a bearer header, and token connections send `token_auth` in the form body. The token never appears in an address. Redirects are refused, and requests time out after 30 seconds.

### Large reports and landing pages

- **`Others` rows:** for ranges of up to 31 days, Adport looks up the daily labels when Matomo groups sources or mediums as `Others`. It uses them only if every day is complete and the visits add up. The numbers still come from the whole range.
- **Many campaigns:** By default, Matomo keeps the 50 largest campaigns for each source and medium, and groups the rest as `Others`. Adport shows the grouped campaigns without source and medium, and adds a note.
- **Landing pages** need Matomo to provide segmented archives for exact entry addresses. Adport checks them against the recorded entry visits. An incomplete archive returns an error that says what to do.
- **Pages with very many address variants,** such as a click ID in every address, do not fit into one Matomo request. Adport leaves such a page out, adds a note and continues with the next page. A shorter date range can bring it back.
- **Entry pages without a plain web address,** such as app screens or addresses with a login, are left out with a note.
- **Addresses in results** leave out query strings and fragments.

See Matomo's [Reporting API](https://developer.matomo.org/guides/reporting-api).

<!-- /accordion -->
