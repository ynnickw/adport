# Pinterest Ads

Compare Pinterest spend, outbound clicks and checkouts, and prepare campaign, Pin and catalog changes from your assistant. [Who can apply a preview?](../approving-changes.md)

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Ad platforms** in your project and choose Pinterest Ads.
2. **Sign in with Pinterest.** Use a login that can open the ad account.
3. **Choose the accounts** your assistant may use, then save.

The connection covers ads only. Pins and catalogs need [extra permissions](#extra-permissions).

### Command line

You need your own app at [Pinterest Developers](https://developers.pinterest.com/apps/). Trial access is for testing. Get Standard access before you connect external users.

1. **Get the app ID and secret** after Pinterest approves the app.
2. **Register the redirect URI** `http://localhost:53686/callback` exactly as written, without a secondary redirect.
3. **Set the secret** as `PINTEREST_CLIENT_SECRET` in your terminal environment. Do not paste it into chats, issues or command history.
4. **Connect** and authorize `ads:read` and `ads:write`:

   ```sh
   adport connect pinterest
   ```

Add `--no-browser` to open the sign-in link yourself. Adport checks that it can find your ad accounts before it replaces saved credentials.

<!-- /tabs -->

## Try it

```prompt
Compare Pinterest campaign spend, outbound clicks and checkout value for the last 30 days.
```

```prompt
List my Pinterest campaigns. Separate drafts, active campaigns and archived campaigns.
```

```prompt
Preview a 10% lower budget for the Pinterest campaign I name. Keep its budget type and do not apply it yet.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| [Campaigns and ads](pinterest-campaign-setup.md) | Status, settings, keywords, audience estimates | Campaigns, ad groups, ads, targeting, bids, keywords |
| [Budgets](pinterest-budgets.md) | Amount, currency, fixed or average mode | Amount and daily mode |
| [Pins and media](pinterest-pins.md) | Boards, Pins, video processing | Boards, image and video Pins, Pin text |
| [Audiences](pinterest-audiences.md) | Owned and received audiences, where they are used | Audiences and customer lists |
| [Conversion tags](#conversion-tracking) | Tags, eligible events, event quality | New tags, conversion events |
| [Catalogs and feeds](pinterest-catalogs.md) | Catalogs, feeds, import results | Catalogs and feeds |
| [Catalog items](pinterest-catalog-items.md) | Items you name | Create, edit, replace, delete |
| [Product groups](pinterest-product-groups.md) | Groups, counts, products | Create, edit, delete |
| [Local inventory](pinterest-local-inventory.md) | Stores, prices, availability | Stores and store inventory |

Creating a campaign does not create its ad groups, ads or Pins. Some goals, such as app installs and connected TV, need Pinterest's approval for your account.

## Extra permissions

The normal connection only asks for the two ads permissions. Add more when you need them. In Adport Cloud, open **Manage** next to Pinterest Ads.

| For | Adport Cloud | Command line |
| --- | --- | --- |
| Public boards, Pins and media | **Enable Pin management** | `adport connect pinterest --pin-management` |
| Secret boards and Pins | **Enable secret Pin management**, shown after the public permission | `adport connect pinterest --secret-pins` |
| Catalogs, feeds and items | **Enable catalogs** | `adport connect pinterest --catalog-management` |

- **Combining them:** in Adport Cloud, permissions you already gave stay. On the command line, Adport asks again for the permissions of the stored connection, so you only add the new flag. To drop a permission, run `adport disconnect pinterest` first. Connections saved with Adport 0.24.0 or older need every flag once more.
- **Pinterest decides:** your app must also have access to these permissions. Adport cannot bypass Pinterest's review or beta limits.

## Conversion tracking

| Tool | What it does |
| --- | --- |
| `pinterest_measurement_context` | Reads the account and its tags. Start here: its `snapshot_hash` is needed for changes |
| `pinterest_conversion_tags`, `pinterest_get_conversion_tag` | Lists tags, optionally without deleted ones (`filter_deleted`), or reads one |
| `pinterest_conversion_tag_eligible_events` | Shows which events are eligible for optimized bidding (OCPM) |
| `pinterest_conversion_tag_page_visits` | Shows page visit data for a tag |
| `pinterest_event_quality` | Shows Pinterest's event quality checks for `1d` or `14d` |
| `pinterest_create_conversion_tag` | Creates a tag. Adport does not install its code on your site |
| `pinterest_send_conversion_events` | Sends 1 to 1,000 web, app or offline events |

Enhanced match is off for new tags. Turning it on needs an explicit consent confirmation. Pinterest offers no way to edit or delete a tag, so Adport has no tool for it.

> [!WARNING]
> `pinterest_send_conversion_events` uses `test: true` by default, but approving it still sends data to Pinterest. Test events are not used for reporting or optimization.

Both modes need `confirm_data_rights: true`. Real events also need `confirm_live_events: true`.

## Contract and reporting decisions

Reports cover the account, campaigns, ad groups and ads. These rules explain why a number can differ from Ads Manager.

| Metric in Adport | What Pinterest counts |
| --- | --- |
| `spend` | `SPEND_IN_MICRO_DOLLAR` |
| `impressions` | Paid impressions (`PAID_IMPRESSION`) |
| `clicks` | Outbound clicks (`OUTBOUND_CLICK_1`) |
| `conversions` | Checkouts only (`TOTAL_CHECKOUT`), not every conversion event |
| `conversion_value` | Checkout value (`TOTAL_CHECKOUT_VALUE_IN_MICRO_DOLLAR`) |

- **Attribution:** 30 days after a click and 1 day after a view. A conversion counts on the day of the ad interaction.
- **Dates:** UTC, including the first and last day. A report covers at most 90 days and can look back at most 90 days. Older dates are rejected, not shortened.
- **Currency:** the account's currency, even though Pinterest's field names say "dollar". Adport does not convert currencies.
- **Missing values** stay empty. Ratios such as cost per checkout are only calculated when their parts exist.

See [report metrics](../reporting-semantics.md) before you compare platforms.

## Technical details

<!-- accordion -->

### Credentials and expiry

Local credentials are stored in `~/.config/adport/credentials.json` with mode 0600. Adport does not include a shared client secret.

For scripts, set `PINTEREST_CLIENT_ID`, `PINTEREST_CLIENT_SECRET` and `PINTEREST_REFRESH_TOKEN` together. Complete stored credentials take priority. If you only use environment variables, you must save renewed refresh tokens yourself.

Access tokens last 30 days. Refresh tokens expire after 60 days without renewal, so you may need to sign in again after a long break.

### Permission names

| Option | Permissions |
| --- | --- |
| Default | `ads:read`, `ads:write` |
| `--pin-management` | Adds `boards:read`, `boards:write`, `pins:read`, `pins:write`, `user_accounts:read` |
| `--secret-pins` | Adds the public ones and `boards:read_secret`, `boards:write_secret`, `pins:read_secret`, `pins:write_secret` |
| `--catalog-management` | Adds `catalogs:read`, `catalogs:write` |

Adport checks that Pinterest granted every requested permission before it replaces the stored connection. If a catalog read fails with HTTP 401 because `catalogs:read` is missing, Adport names the missing permission. Your ads access keeps working.

### Conversion events

- **Matching data:** Pinterest needs hashed emails, hashed mobile advertising IDs, or both the client IP address and user agent. Hashes are lowercase SHA-256.
- **Duplicates:** use stable event IDs that you captured with the event.
- **Values** are decimal strings with an ISO currency, not micros.
- **Privacy:** a preview sends no event data. Review and audit entries show counts, the mode and a checksum. They leave out customer data, source URLs, order IDs and device details.
- **Results** list each row as processed or failed. Partial or missing receipts never count as full success, and events are never sent again automatically. Check event quality before you resend.
- **Permissions:** the existing ads permissions are enough. Adport creates no separate conversion token.

### How changes are sent

Pinterest offers no server-side check for campaign changes, so previews are local. HTTP 200 alone does not prove success: Adport reads the `data` and `exceptions` of each item. Budgets go out as whole micros in `daily_spend_cap` or `lifetime_spend_cap`.

Campaigns go to `/ad_accounts/{id}/campaigns`. Reports use `granularity=TOTAL` and split entity filters into groups of 250 IDs. Spend and value are divided by 1,000,000. Campaign lists include archived and draft campaigns and continue with bookmarks.

### What was tested

Settings, audience estimates and paused campaign and ad group changes were tested live on one test account. See [what was tested for campaigns](pinterest-campaign-setup.md#verification).

Reporting tests use synthetic values, not a live account. Contract tests do not prove attribution, matching, successful live events, your permissions or media processing.

### Pinterest references

The report and campaign formats were checked on 2026-08-31 against Pinterest's [OpenAPI 5.28.0](https://github.com/pinterest/api-description/blob/main/v5/openapi.json), [OAuth documentation](https://developers.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/) and [redirect setup](https://developers.pinterest.com/docs/getting-started/connect-app/). Conversion formats were checked on 2026-11-04, also against the [Conversions API guide](https://developer.pinterest.com/docs/track-conversions/track-conversions-in-the-api/).

<!-- /accordion -->
