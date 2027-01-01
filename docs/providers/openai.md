# OpenAI Ads

Report on ads that appear in ChatGPT, check conversion tracking, and create and change campaigns, ad groups and ads from your assistant. [Who can apply a preview?](../approving-changes.md)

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

`adport disconnect openai` removes only the local copies of this key and of a [conversions key](#send-conversions). Revoke both in Ads Manager.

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

```prompt
Preview an ad group and one ad for the campaign I name. Use the image I attach and keep both paused.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| Campaigns | Status, budgets, results | Create paused, pause, activate, rename, change the budget and dates, archive |
| Ad groups | Status, bidding, results | Create paused, pause, activate, rename, archive |
| Ads | Review status, results | Upload an image, create paused, pause, activate, archive |
| [Conversion tracking](#send-conversions) | Sources, goals, recent events, attributed sales | Send website, store and phone sales or leads |
| [Change history](openai-change-history.md) | What changed and when, also outside Adport | |

You cannot yet edit the bid or context hints of an ad group, edit an ad, manage custom audiences or product feeds, change pixels or goals, use the Bulk API, or set spend-limit windows.

### Tools that read

| Tool | What it does |
| --- | --- |
| `openai_list_campaigns` | Lists every campaign with its status and budgets in micros |
| `openai_ad_groups` | Lists ad groups. Filter with `campaign_id` |
| `openai_ads` | Lists ads with their review status. Filter with `ad_group_id` |
| `openai_conversion_sources` | Lists pixel and Conversions API sources with their `pixel_id` |
| `openai_conversion_event_settings` | Lists conversion goals: event type, window, sources and the campaigns that use them |
| `openai_conversion_events` | Shows a sample of the events one source received in about the last 15 minutes, so you can check a test. A missing event does not prove that tracking is broken. OpenAI offers this only to accounts it has enabled. Event payloads are left out |
| `openai_conversion_insights` | Returns click and view conversions, attributed sales and optional counts per event, for each entity or the whole account |
| `openai_change_history` | Lists what changed in the account and when, with the value before and after |

### Tools that change

| Tool | What it does |
| --- | --- |
| `openai_create_campaign` | Creates a paused campaign with exactly one spend limit |
| `openai_create_ad_group` | Creates a paused ad group with its bidding and context hints |
| `openai_upload_image` | Uploads a JPEG, PNG or WebP image for an ad |
| `openai_create_ad` | Creates a paused ad with a headline, text, landing page and one uploaded image |
| `campaign_rename`, `ad_group_rename` | Renames a campaign or an ad group. Set `provider` to `openai` |
| `openai_set_campaign_status` | Sets a campaign to `active` or `paused` |
| `openai_set_campaign_schedule` | Changes a campaign's start and end time, or removes the end time |
| `openai_set_ad_group_status` | Sets an ad group to `active` or `paused` |
| `openai_set_ad_status` | Sets an ad to `active` or `paused` |
| `openai_archive_entity` | Archives one campaign, ad group or ad for good. OpenAI has no delete, and archived items can never run again |
| `openai_set_budget` | Changes the existing daily or lifetime limit. It cannot switch between the two |

A new campaign can also have a schedule, countries or location IDs, and either a bidding type or an objective with a billing event. Conversion bidding needs one event setting. Without countries or location IDs, OpenAI uses the default places of your account. The preview says so, and the result shows the places OpenAI saved if it returns them.

## Ad groups and ads

Create the campaign first, then the ad group, then upload an image and create the ad.

### Choose the bidding

The strategy has to fit what the campaign optimizes for. Adport checks this in the preview.

| Campaign goal | Strategies | `bid_micros` |
| --- | --- | --- |
| Impressions | `fixed_bid` | Maximum bid for one impression. A price of 60.00 per 1,000 impressions is `60000` |
| Clicks | `target_cpc`, `fixed_bid`, `maximize_clicks` | Target cost or maximum bid for one click |
| Conversions | `target_cpa`, `fixed_bid`, `maximize_conversions` | Target cost or maximum bid for one conversion |

- **The `maximize_` strategies** take no bid. OpenAI sets every bid itself, so only the campaign budget limits the spend. They need a daily limit.
- **A maximum bid can become a target.** On some accounts, OpenAI saves `fixed_bid` as `target_cpc` or `target_cpa`. The result tells you when that happens.
- **Context hints** describe situations in which your product is useful. They guide when the ads appear.

### Prepare the ad

| Part | Limit |
| --- | --- |
| Headline (`title`) | 3 to 50 characters |
| Text (`body`) | Up to 100 characters |
| Image | At least 640 × 640 pixels, up to 20 MiB |

OpenAI reviews an ad as soon as it is created, even while it is paused. `openai_ads` shows the review status.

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

## Send conversions

Send sales and leads of the last 7 days, from your website, a store, the phone or email. The steps and columns are in [Send conversions](../send-conversions.md).

1. **Create the key once.** OpenAI needs a separate key for sending. `openai_create_conversions_key` creates and stores it in Adport when the change is applied. Nobody sees it.
2. **Choose the source.** `openai_conversion_sources` shows its `pixel_id`.
3. **Send the events** with `openai_send_conversion_events`. OpenAI checks them during the preview without saving them.

```prompt
Send the phone orders in the CSV "orders" from my media library to OpenAI Ads as purchases in euros.
Show me the preview first.
```

Names such as Purchase and Lead become OpenAI's `order_created` and `lead_created`. Names OpenAI does not know are sent as custom events.

> [!IMPORTANT]
> The key works until you revoke it in OpenAI Ads Manager, also after you disconnect OpenAI from Adport. OpenAI may refuse to create keys for some accounts.

## Technical details

<!-- accordion -->

### Credentials

The command line reads the account with `GET /v1/ad_account` before it stores the key with file mode `0600`. Without stored credentials, the CLI and the MCP server read `OPENAI_ADS_API_KEY` from the environment.

Partner keys and the Ads OAuth flow (`OpenAI-Ad-Account` header) are not supported yet.

### How changes are verified

- **After each change,** Adport compares OpenAI's answer with every field you submitted, including targeting and schedule. If they differ, it reports an error with the resource ID.
- **Locations:** OpenAI turns country codes into location records. Adport compares them with the approved countries and location IDs, and rejects missing, changed or extra ones.
- **Budgets:** Adport rejects an answer that contains a second spend limit.
- **New campaigns, ad groups and ads** send an `Idempotency-Key`. An explicit `objective` needs `billing_event_type`. Leave out both to use only `bidding_type`.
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
- **Ad groups and ads checked live** on 2026-12-23: ad groups with `target_cpc`, `fixed_bid` and `maximize_clicks`, an image upload, one ad, both renames, and archiving everything again. All of it stayed paused. The account saved `fixed_bid` as `target_cpc`.
- **Conversions checked live** on 2026-12-25: creating a conversions key, and sending one made-up purchase that then showed up in the event check.
- **Not tested live:** activating anything, and reports with real delivery or conversions. No money was spent.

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
