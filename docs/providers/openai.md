# OpenAI Ads

Report on ads that appear in ChatGPT, check conversion tracking, and prepare campaign, status and budget changes from your assistant. You approve every change first.

## Connect

You need an Advertiser API key. Create one in [Ads Manager settings](https://ads.openai.com/settings). Each key belongs to exactly one ad account.

<!-- tabs -->

### Adport Cloud

Only owners and admins can manage this connection.

1. **Open Accounts → Ad platforms** in your project, choose OpenAI Ads, then **Connect**.
2. **Enter your Advertiser API key.** Adport checks the key before it replaces an existing connection, and stores it encrypted.
3. **Select the ad account** and save.

To disconnect, remove the connection in Adport. This deletes the stored key, but the key itself still works until you revoke it in OpenAI Ads Manager.

### Command line

1. **Set the key** as `OPENAI_ADS_API_KEY` in your shell environment. Keep it out of your shell history.
2. **Connect.** Adport reads the key's ad account, then saves the key on your machine:

   ```sh
   adport connect openai
   ```

`adport disconnect openai` removes only the local copy. Revoke the key in Ads Manager.

<!-- /tabs -->

## Try it

```prompt
Compare OpenAI Ads campaign spend and conversions for the last two weeks.
```

```prompt
Show the conversion goals and sources connected to my OpenAI Ads campaigns.
```

```prompt
Preview a spend-limit change for the campaign I name. Keep the existing limit type.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| Campaigns | Status, budgets, results | Create paused, pause, activate, change the budget and dates, archive |
| Ad groups | Status, results | Pause, activate, archive |
| Ads | Review status, results | Pause, activate, archive |
| Conversion tracking | Sources, goals, recent events, attributed sales | Not available |

You cannot yet create ad groups or ads, upload files, manage custom audiences or product feeds, change pixels or goals, use the Bulk API, or set spend-limit windows.

### Tools that read

| Tool | What it does |
| --- | --- |
| `openai_list_campaigns` | Lists every campaign with its status and budgets in micros |
| `openai_ad_groups` | Lists ad groups. Filter with `campaign_id` |
| `openai_ads` | Lists ads with their review status. Filter with `ad_group_id` |
| `openai_conversion_sources` | Lists pixel and Conversions API sources with their `pixel_id` |
| `openai_conversion_event_settings` | Lists conversion goals: event type, window, sources and the campaigns that use them |
| `openai_conversion_events` | Shows the latest events one source received, so you can check that tracking arrives. Event payloads are left out |
| `openai_conversion_insights` | Returns click and view conversions, attributed sales and optional counts per event, for each entity or the whole account |

### Tools that change

| Tool | What it does |
| --- | --- |
| `openai_create_campaign` | Creates a paused campaign with exactly one spend limit |
| `openai_set_campaign_status` | Sets a campaign to `active` or `paused` |
| `openai_set_campaign_schedule` | Changes a campaign's start and end time, or removes the end time |
| `openai_set_ad_group_status` | Sets an ad group to `active` or `paused` |
| `openai_set_ad_status` | Sets an ad to `active` or `paused` |
| `openai_archive_entity` | Archives one campaign, ad group or ad for good. OpenAI has no delete, and archived items can never run again |
| `openai_set_budget` | Changes the existing daily or lifetime limit. It cannot switch between the two |

A new campaign can also have a schedule, countries or location IDs, and either a bidding type or an objective with a billing event. Conversion bidding needs one event setting.

## Budgets

- **Amounts are in micros.** One million micros is one unit of the account's currency. The smallest amount Adport accepts is 1,000,000.
- **OpenAI's minimum depends on the currency.** One tested EUR account needed a daily limit of at least 15,000,000 micros.
- **A campaign has one limit,** daily or lifetime. Adport changes the amount but does not remove or replace a lifetime limit. See OpenAI's [budget guide](https://developers.openai.com/ads/bidding-and-budgets).

> [!NOTE]
> OpenAI has no test mode for these changes, so the preview is a check by Adport. It does not confirm that OpenAI accepts the budget.

## Reporting semantics

| Topic | How it works |
| --- | --- |
| Levels | Account, campaign, ad group and ad |
| Dates | Days in the ad account's time zone. The end date is included |
| Spend and sales | Whole units of the account's currency, not micros |
| Conversions | Goal conversions from clicks and views together |
| Attribution | OpenAI's defaults: 30 days after a click, 1 day after a view, counted at the time of the ad event |
| Conversion value (`conversion_value`) | Attributed sales from orders (`order_created_attributed_sales`) |

- **CTR, CPC, CPM, CPA and ROAS** are calculated by Adport from the totals. They stay empty when they would divide by zero.
- **Missing values stay empty.** They are never shown as zero.

## Technical details

<!-- accordion -->

### Credentials

The command line reads the account with `GET /v1/ad_account` before it stores the key with file mode `0600`. Without stored credentials, the CLI and the MCP server read `OPENAI_ADS_API_KEY` from the environment.

Partner keys and the Ads OAuth flow (`OpenAI-Ad-Account` header) are not supported yet.

### How changes are verified

- **After each change,** Adport compares OpenAI's answer with every field you submitted, including targeting and schedule. If they differ, it reports an error with the resource ID.
- **Locations:** OpenAI turns country codes into location records. Adport compares them with the approved countries and location IDs, and rejects missing, changed or extra ones.
- **Budgets:** Adport rejects an answer that contains a second spend limit.
- **New campaigns** send an `Idempotency-Key`. An explicit `objective` needs `billing_event_type`. Leave out both to use only `bidding_type`.
- **No previous limit:** if the limit was not set, the preview has no `fromMicros` and only your fixed budget caps apply.

### Report requests

Reports use `GET /v1/ad_account/insights` with `time_granularity=none` and one `date_range`. The level sets `aggregation_level`, and the account level is `ad_account`. Conversion insights use `POST /v1/conversions/insights`.

- **Field names:** requests use names such as `campaign.id` and `campaign.spend`. Answers use `campaign_id` and `spend`. Conversions and attributed sales are requested without a prefix.
- **Lists in the address** need brackets: `fields[]=campaign.id` and `time_ranges[]=...`. Repeating plain `fields` returns HTTP 400.

### What was tested

Selected reads and paused changes were checked on a real account on 2026-11-18. Automated tests use made-up answers based on the official OpenAPI 2.3.0 contract.

- **Checked live:** account, campaign, ad group, ad, source and goal lists, conversion insights, and reports at all four levels for `today` and `last_7_days`. The CLI connection and local MCP reports also passed.
- **Changes checked live:** campaign creation with country targeting and a schedule, all three pause actions, and a budget increase that was then restored.
- **Dates checked live** on 2026-12-23: setting, removing and restoring the end time of a paused campaign.
- **Not tested live:** activating anything, and reports with real delivery or conversions. No money was spent. The event check returned an empty list for the real source.

Account-level lists can lag behind recent changes, so the budget check read the campaign directly.

### OpenAI references

| Area | Source |
| --- | --- |
| Sign-in, base address, rate limits | [API overview](https://developers.openai.com/ads/api-overview) |
| Accounts | [Ad Account reference](https://developers.openai.com/ads/api-reference/ad-account) |
| Campaigns, ad groups, ads | [Campaigns](https://developers.openai.com/ads/api-reference/campaigns), [Ad groups](https://developers.openai.com/ads/api-reference/ad-groups), [Ads](https://developers.openai.com/ads/api-reference/ads) |
| Insights | [Insights reference](https://developers.openai.com/ads/api-reference/insights) |
| Full contract | [OpenAPI spec](https://developers.openai.com/ads/openapi.json) |

<!-- /accordion -->
