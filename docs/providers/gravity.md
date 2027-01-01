# Gravity

Report on ads shown inside AI assistants and chat apps, check conversion tracking, and prepare campaigns, ads and budget changes. [Who can apply a preview?](../approving-changes.md)

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Ad platforms** in your project, choose Gravity, then **Connect**.
2. **Choose the permissions** for the project. For reports only, change the preselected option to **Read campaigns and reports**.
3. **Sign in to Gravity** as an advertiser owner or admin and approve the permissions.
4. **Confirm the advertiser** in Adport. Enabling it uses one ad account slot.

| Permission | What the assistant can do |
| --- | --- |
| Read campaigns and reports | Only read |
| Read and edit campaigns | Read and edit |
| Read, edit and change spend (preselected) | Read, edit and change spend |

You can also choose **Use an advertiser API key**. To revoke a key, an administrator rotates it in the Gravity dashboard.

### Command line

1. **Copy the advertiser API key** from the [Gravity dashboard](https://app.trygravity.com) under **Settings → Organization**. Only owners and admins can see it.
2. **Set the key** as `GRAVITY_API_KEY` in your shell environment.
3. **Connect.** Adport reads the key's advertiser, then saves the key on your machine:

   ```sh
   adport connect gravity
   ```

`adport disconnect gravity` removes only the local copy. Rotate the key in Gravity to revoke it.

> [!WARNING]
> A key has full access to one advertiser account and cannot be limited. Keep it out of your shell history and out of issues.

<!-- /tabs -->

## Try it

```prompt
Show Gravity campaign spend and conversions for the last seven complete days.
```

```prompt
List the ads in this Gravity ad group and show their review status.
```

```prompt
Preview pausing the Gravity campaign I name. Do not apply it yet.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| Campaigns | Status, delivery, budgets, lifetime totals | Create, pause, activate, rename, change the budget |
| Ad groups | Manual and generated groups | Create, pause, activate |
| Ads | Text, image, review status | Create in manual groups, pause, activate |
| [Conversions](#send-conversions) and pixels | Records, daily counts, installation status | Send sales and leads, register a pixel |
| Billing | Spend, billed, unbilled, credits | Not available |

To edit existing ad text or targeting, use Gravity's dashboard or API.

Campaigns, ad groups and ads cannot be deleted or archived, because Gravity's API does not allow it. Pause them instead.

### Tools that read

| Tool | What it does |
| --- | --- |
| `gravity_list_campaigns` | Lists campaigns with status, delivery, budgets in dollars and lifetime totals. Filter with `status` |
| `gravity_ad_groups` | Lists ad groups with up to 100 ads each. Filter with `campaign_id`, or add `include_archived`. Without `campaign_id`, Gravity lists at most 2,000 groups, and `truncated` shows if the list is cut off |
| `gravity_ads` | Lists the ads of one group. When Gravity supplies the total, it also shows if the list is cut off |
| `gravity_get_ad` | Shows one generated or manual ad with its content and review status |
| `gravity_conversions` | Lists recent conversions with type, value in cents, source and attribution. `limit` goes up to 500 |
| `gravity_conversion_stats` | Counts conversions per day and event type for a date range or lookback |
| `gravity_pixels` | Shows sites with a pixel, and whether it is active and installed. `url` is null when Gravity lists no site address |
| `gravity_billing` | Shows total spend, billed and unbilled amounts and credits in dollars |

### Tools that change

| Tool | What it does |
| --- | --- |
| `gravity_create_campaign` | Creates a draft campaign with one generated ad group |
| `gravity_create_ad_group` | Adds a manual or generated group, paused by default. A generated group needs a target context |
| `gravity_create_ad` | Adds a headline (up to 50 characters), text (up to 100), call to action (up to 30) and destination to a manual group, paused by default |
| `gravity_send_conversion_events` | Sends sales and leads from a CSV or a short list |
| `gravity_create_pixel` | Registers a site's conversion pixel. Gravity checks the installation in the background |
| `gravity_set_campaign_status` | Sets a campaign to `active` or `paused` |
| `gravity_set_campaign_schedule` | Changes a campaign's start and end time. An end time can be moved but not removed |
| `gravity_set_ad_group_status` | Sets an ad group to `active` or `paused` |
| `campaign_rename`, `ad_group_rename` | Renames a campaign or an ad group. Set `provider` to `gravity` |
| `gravity_set_ad_status` | Sets a manual ad to `active` or `paused`. For generated ads, pause their ad group |
| `gravity_set_budget` | Changes the existing daily or total budget. It cannot switch between the two |

## Create a campaign

| Setting | Rule |
| --- | --- |
| Budget | Exactly one daily or total budget, in micros and whole cents |
| End | A total budget needs `end_time` |
| Objective | `conversions` needs `conversion_type` |
| Target | A `context` that describes where the ads fit. A negative context and a brand name are optional |
| Optional | Schedule, countries, devices, English only |
| Status | Draft by default. `active` is changed to paused |

When you activate a campaign, Gravity checks billing and the conversion event. It may send the campaign to review again.

> [!WARNING]
> If creating a campaign times out, check `gravity_list_campaigns` before you try again. Gravity may already have accepted it, and a retry can create a second campaign.

## Read the reports

| Topic | How it works |
| --- | --- |
| Days | Cut in UTC. The end date is included |
| Currency | US dollars, in whole units and not micros |
| Conversion value (`conversion_value`) | Gravity's `total_revenue` |
| Account and campaign level | Includes conversions and revenue |
| Ad level | Impressions, clicks and spend. Each row is one campaign and ad unit |

- **CTR, CPC, CPM, CPA and ROAS** are calculated by Adport. They stay empty when they would divide by zero.
- **Missing values stay empty.** They are never shown as zero.
- **To pause an ad from a report,** use the manual ad ID from `gravity_ad_groups`. The report ID (`campaign_id/ad_unit_id`) is a different one.

If Gravity returns no recent conversions, Adport adds the available 30-day total as `conversion_stats`, with the same event type filter. It leaves the total out when you filter by campaign or attribution, because those filters apply only to the recent list.

## Send conversions

Send sales and leads from your website, app, store, phone, email or chat with `gravity_send_conversion_events`. The steps and columns are in [Send conversions](../send-conversions.md).

You need a Gravity API key with the `conversions` scope. A connection through the Gravity login cannot send events, because Gravity offers no action for it.

To try it first, add any `test_event_code`. Gravity then checks the events without counting them. With the code from Gravity's Events Manager, the test also unlocks the event for conversion campaigns.

If Gravity refuses single events, the result says how many and why. Sending is tested with simulated answers, not yet in a live account. The rules are from [Track conversions](https://docs.trygravity.com/advertisers/server-conversions), read on 25 December 2026.

## Technical details

<!-- accordion -->

### Sign-in and credentials

Adport publishes its public OAuth client data at `/oauth/clients/gravity` on its HTTPS Cloud address and uses PKCE. The callback is `/api/oauth/gravity/callback`. An operator needs no shared key or client secret. See Gravity's [sign-in and permission guide](https://docs.trygravity.com/advertisers/claude-chatgpt).

Adport stores and refreshes each project's grant in its encrypted vault, and asks Gravity to revoke it when you disconnect, unless another connection may use the same login. Sign-in uses Gravity's advertiser MCP resource. If Gravity returns its own approval plan or has no matching operation, Adport tells you.

On the command line, Adport reads the advertiser with `GET /info` and stores the key with file mode `0600`. Without stored credentials, the CLI and MCP server read `GRAVITY_API_KEY`. The account ID is the key's `advertiser_id`. Adport never shows the login email that `/info` also returns.

### How changes are verified

Previews are checks by Adport, because Gravity has no test mode. After a change, Adport compares the name, status, objective and budget with what you submitted. If they differ, it reports an error with the resource ID.

Gravity documents no idempotency key for new campaigns.

### Report requests

| Level | Endpoint |
| --- | --- |
| Account, campaign | `GET /metrics`, one call per campaign and at most five at once |
| Ad group | `GET /ad-group-metrics`, in pages with `offset`. `entity.campaignId` tells groups with the same name apart |
| Ad | `GET /ad-unit-metrics`. Rows that come from campaign totals are labeled |

Requests send `tz=UTC`, and `end_date` is included. Conversion stats add up smaller time blocks by the date Gravity returns and keep Gravity's totals.

### API behavior

- **API key requests** go to `https://platform.trygravity.com/advertiser-dashboard/` with the header `X-API-Key`.
- **Rate limit:** about 100 requests per second per IP address. HTTP 429 is not retried. The error shows the `Retry-After` delay.
- **Errors** have an `error.code` such as `auth_missing`. Older answers use `detail`, sometimes as `{ code, message }`.
- **HTTP 402** means that billing is not set up or has failed.

### What was tested

Automated tests cover signed-in reads and changes with Gravity's published API examples. Without a key, the live API answered with HTTP 401 and `auth_missing`. Live delivery, spend and changes still need a test with an approved advertiser account.

### Gravity references

| Area | Source |
| --- | --- |
| Overview | [Gravity documentation](https://docs.trygravity.com) |
| Sign-in and key rotation | [Advertiser API overview](https://docs.trygravity.com/api-reference/advertiser/overview) |
| Campaigns | [Campaign API](https://docs.trygravity.com/api-reference/advertiser/campaigns) |
| Ad groups and ads | [Ad group and ad API](https://docs.trygravity.com/api-reference/advertiser/ad-groups) |
| Metrics, conversions, billing | [Reporting API](https://docs.trygravity.com/api-reference/advertiser/reports) |
| Pixels | [Pixel API](https://docs.trygravity.com/api-reference/advertiser/pixels) |

<!-- /accordion -->
