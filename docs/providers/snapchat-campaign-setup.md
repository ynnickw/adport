# Snapchat campaigns and creative

Create paused Snapchat campaigns with ad squads and ads, upload images and videos, and manage audiences and measurement.

## Build a campaign

1. **Create the campaign** with `snapchat_create_campaign`.
2. **Add an ad squad** with `snapchat_create_adsquad`. Set targeting, placement, optimization and exactly one budget: daily or lifetime.
3. **Upload media and add a creative.** See [Creatives](#creatives).
4. **Add an ad** with `snapchat_create_ad`. It connects the creative to the ad squad.
5. **Review and activate.** Campaigns, ad squads and ads start paused under the default limits, even if you ask for `ACTIVE`.

```prompt
Create a paused Snapchat campaign with one ad squad for Germany and a daily budget of 10 euros.
Show me each preview.
```

Amounts are whole micros. A daily ad squad budget is at least 5,000,000 micros, which is 5 units of the account's currency.

## Find and change campaigns

| Tool | What it does |
| --- | --- |
| `snapchat_list_campaigns`, `snapchat_adsquads`, `snapchat_ads` | Lists campaigns, ad squads or ads. Pass `next_cursor` for the next page |
| `snapchat_get_entity` | Reads one campaign, ad squad or ad |

| Tool | What it changes |
| --- | --- |
| `snapchat_set_campaign_status`, `snapchat_set_adsquad_status`, `snapchat_set_ad_status` | Pauses or activates one level |
| `snapchat_set_campaign_schedule` | A campaign's start and end time. `end_time: null` removes the end |
| `campaign_rename`, `ad_group_rename` | Renames a campaign or an ad squad. Set `provider` to `snapchat` |
| `snapchat_set_budget` | Campaign daily budget or lifetime cap |
| `snapchat_set_adsquad_budget`, `snapchat_set_adsquad_bidding` | Ad squad budget or bid |
| `snapchat_update_adsquad`, `snapchat_update_ad` | Other settings of an ad squad or ad |
| `snapchat_delete_entity` | Permanently deletes a campaign, ad squad or ad |

An ad squad can have its own end time and then stops before its campaign. The preview of a new campaign end names those ad squads.

> [!WARNING]
> Deleting cannot be undone. Look at what is inside a campaign or ad squad first. To stop delivery, pause it instead.

## Targeting

| Tool | What it does |
| --- | --- |
| `snapchat_targeting_options` | Lists countries, demographics, devices and interests. Lifestyle categories need a country |
| `snapchat_audience_size` | Estimates the audience of an ad squad |
| `snapchat_update_targeting` | Changes the targeting you supply |

- **What you leave out** stays. A list you supply replaces the old list.
- **Several countries** need a demographic entry with a single language.
- **Long targeting:** Snapchat stores more than 500 targeting entries separately. Change such an ad squad in Snapchat Ads Manager.
- **Review:** a targeting change triggers a review by Snapchat and can briefly interrupt delivery.

## Creatives

1. **Create a media entry** of the type `IMAGE` or `VIDEO` with `snapchat_create_media`.
2. **Upload the file** with `snapchat_upload_media`. Use a file from the [media library](../creative-media.md), or a `file_path` on the command line.
3. **Choose a Public Profile.** `snapchat_public_profiles` lists the ones already shared with your account.
4. **Create the creative** with `snapchat_create_creative`. The media must be `READY`.

| File | Limit |
| --- | --- |
| PNG or JPEG | 5 MB |
| MP4 or MOV, command line | 100 MiB |
| MP4 or MOV, Adport Cloud | 50 MiB |

You can create Snap, web, app, deep link, story and lens creatives. Lenses themselves come from Snap's own tools.

### Edit a creative

`snapchat_creatives` shows your creatives with text, images and videos. `snapchat_update_creative` changes the text, the button and the attachment.

> [!WARNING]
> An edit changes every ad that uses the creative and triggers a review. The preview lists those ads.

You can only replace the image or video while no ad uses the creative. Otherwise, make a new creative and a new paused ad. An existing ad cannot switch to another creative.

## Audiences

| Tool | What it does |
| --- | --- |
| `snapchat_audiences`, `snapchat_get_audience` | Shows audiences and whether they are ready. Members are never shown |
| `customer_list_upload` | Uploads a normal CSV to a new or existing customer list |
| `snapchat_create_customer_audience` | Creates an empty customer list |
| `snapchat_create_website_audience`, `snapchat_create_mobile_audience` | Uses events from your website or app |
| `snapchat_create_engagement_audience` | Uses people who engaged with your ads |
| `snapchat_create_profile_audience` | Uses people who engaged with your Public Profile |
| `snapchat_create_lookalike` | Finds people similar to an existing audience |
| `snapchat_update_audience` | Changes name, description or retention |
| `snapchat_delete_audience` | Deletes an audience |

Retention is how long people stay in the audience. It is 395 days for ad engagement and at most 180 days for profile and lookalike audiences. For customer lists, `9999` means forever.

### Customer lists

Use a normal CSV with emails, phone numbers or advertising IDs. Adport hashes the data and creates the audience with one approval. See [Customer lists](../customer-lists.md) for the steps.

```prompt
Upload the CSV "customers" from my media library to a new Snapchat audience "Customers 2026".
Show me the preview first.
```

If you already hashed the data by Snapchat's rules, use `snapchat_add_audience_users` and `snapchat_remove_audience_users` with up to 10,000 different people per call. They reject data that is not hashed. `snapchat_clear_audience_users` empties the list. Changing, clearing or deleting an audience can affect ads that use it.

## Measurement

| Tool | What it does |
| --- | --- |
| `snapchat_pixels`, `snapchat_mobile_apps` | Lists Pixels and apps available to the account |
| `snapchat_custom_conversions` | Lists custom conversion rules of a Pixel or app |
| `snapchat_send_conversion_events` | [Sends sales and leads](#send-conversions) from a CSV or a short list |
| `snapchat_rename_pixel` | Renames a Pixel that your account owns |
| `snapchat_set_adsquad_measurement` | Connects an existing Pixel or Snap App to an ad squad |
| `snapchat_create_custom_conversion` | Creates a conversion rule |
| `snapchat_delete_custom_conversion` | Permanently deletes a rule based on your own Pixel |

Create new Pixels in Snapchat Ads Manager. These tools do not install tracking code. Rules based on a Snap App cannot be deleted here, because Adport cannot prove that the app belongs to your account.

### Send conversions

Send website events up to 7 days old and store or phone sales up to 28 days old to a Pixel. The steps and columns are in [Send conversions](../send-conversions.md).

```prompt
Send the store sales in the CSV "sales-december" from my media library to my Snapchat Pixel.
They are purchases in euros. Show me the preview first.
```

- **Purchases** need a value and a currency. Website events need the page address.
- **Your own events** use the names `CUSTOM_EVENT_1` to `CUSTOM_EVENT_5`.
- **To try it first,** add any `test_event_code`. Snapchat then checks the events without counting them.
- **If you connected Snapchat before 26 December 2026,** connect it again. Sending needs a permission that older connections do not have.

App events are not supported. Sending was tested with a live Pixel on 26 December 2026: Snapchat accepted a website purchase sent with a test code.

## Technical details

<!-- accordion -->

### How changes are checked

Snapchat offers no test mode for these changes, so previews say `serverValidated: false`. Before a change, Adport checks that every parent belongs to your account. Afterwards it compares IDs, ownership, status and amounts. If something is unexpected, it returns the known IDs so that you can check them. Changes are never repeated automatically.

Budget updates keep the existing daily or lifetime type. Bids in money are checked against your limits. The deprecated `MIN_ROAS` bid strategy is not available. Audience size uses Snapchat's `audience_size_v2` estimate, and targeting options support the HCE filter.

### Uploads

`snapchat_upload_media` needs the `snapchat_media_id`, the source as `media_id` or `file_path`, and `expected_sha256`. It rejects entries that already have a file, the wrong media type, other accounts and changed files. Files above 32 MB are sent in parts. A finished upload does not mean that the media is ready or that an ad runs.

### Creative edits

Fields you leave out stay. Adport checks whether the button fits the attachment type. If media permissions are missing, you still see the text and a warning. Phone number verification, Lens Studio, product catalogs and lead forms are not covered.

### Audience data

Previews and the audit log show only counts and a checksum. The preview card for `snapchat_add_audience_users` and `snapchat_remove_audience_users` has no approve button, so approve in the chat. The approved data is kept privately for the 15 minutes in which you can approve. Snapchat's error messages are shown without hashes and logins. Event audiences must include past events (prefill).

Campaigns, profiles, apps and Pixels used by an audience must already be available to the account.

### What was tested

Tests use Snapchat's documented examples and simulated requests. They are not live tests. Real Snapchat calls and the creative previews in Claude and ChatGPT still need separate checks.

### Snapchat references

Checked on 2026-11-03.

- **Ads:** [ad squads](https://developers.snap.com/marketing-api/Ads-API/ad-squads), [ads](https://developers.snap.com/marketing-api/Ads-API/ads), [creatives](https://developers.snap.com/marketing-api/Ads-API/creatives), [media](https://developers.snap.com/marketing-api/Ads-API/media), [targeting](https://developers.snap.com/marketing-api/Ads-API/targeting) and [shared profiles](https://developers.snap.com/marketing-api/Public-Profile-API/ProfileAssetManagement#list-sharing-policies)
- **Audiences:** [customer lists](https://developers.snap.com/marketing-api/Ads-API/audience-creation/customer-lists), [website events](https://developers.snap.com/marketing-api/Ads-API/audience-creation/website-events), [mobile events](https://developers.snap.com/marketing-api/Ads-API/audience-creation/mobile-app-events), [ad engagement](https://developers.snap.com/marketing-api/Ads-API/audience-creation/ad-engagement), [profile engagement](https://developers.snap.com/marketing-api/Ads-API/audience-creation/profile-engagement) and [lookalikes](https://developers.snap.com/marketing-api/Ads-API/audience-creation/lookalikes)
- **Measurement:** [Snap Pixel](https://developers.snap.com/marketing-api/Ads-API/snap-pixel) and [custom conversions](https://developers.snap.com/marketing-api/Ads-API/custom-conversions), and the [Conversions API](https://developers.snap.com/marketing-api/Conversions-API/UsingTheAPI)

<!-- /accordion -->
