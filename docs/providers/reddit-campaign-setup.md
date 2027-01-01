# Reddit Ads campaigns and creative

Create paused campaigns, ad groups and ads on Reddit, add your images and videos, and edit ad copy without touching the original post.

## See what you have

| Tool | What it shows |
| --- | --- |
| `reddit_campaigns` | Campaigns with status, objective and shared budget |
| `reddit_ad_groups` | Ad groups with targeting, bids and budgets |
| `reddit_ads` | Ads with their copy and media |
| `reddit_get_entity` | One campaign, ad group or ad by its ID |
| `reddit_funding_instruments` | The payment sources a new campaign can use, and why one cannot run |
| `reddit_targeting_options` | Locations, communities, interests, languages, carriers, devices and third-party audiences to choose from |

If you may not read a post, you still see the ad's settings, with a warning.

## Create a campaign

1. **Create the campaign** with `reddit_create_campaign`. It needs a payment source from `reddit_funding_instruments`. The objective is `CLICKS` unless you choose another one.
2. **Create an ad group** with `reddit_create_ad_group`. Set a budget and a bid, unless the campaign has a shared budget (CBO).
3. **Create a post,** as described [below](#create-a-post).
4. **Create the ad** from the post with `reddit_create_ad`. To track visits, add `click_url_query_parameters`, a list of up to 14 names and values such as `utm_source` and `reddit`.

Each step needs its own approval. With [paused creation](../approving-changes.md) on, new campaigns, ad groups and ads start paused. New ad groups do not use targeting expansion unless you turn it on.

> [!NOTE]
> Reddit has no test mode for these changes. A preview shows what Adport would send. It does not prove that Reddit will accept it.

## Change what is there

| Tool | What it does |
| --- | --- |
| `reddit_set_campaign_status`, `reddit_set_ad_group_status`, `reddit_set_ad_status` | Pauses or activates |
| `reddit_set_budget` | Changes a campaign's shared budget |
| `reddit_set_ad_group_budget`, `reddit_set_ad_group_bidding` | Changes the budget or bid of an ad group without a shared budget |
| `reddit_update_ad_group` | Changes the name, start or end |
| `reddit_set_ad_group_schedule` | Changes only the start and end of an ad group. `end_time: null` removes the end |
| `campaign_rename`, `ad_group_rename` | Renames a campaign or an ad group. Set `provider` to `reddit` |
| `reddit_update_targeting` | Changes the targeting you supply and keeps the rest |
| `reddit_update_ad` | Changes the name, the destination, the tracking parameters or the post of one ad |
| `reddit_archive_entity` | Archives a campaign, ad group or ad |

- **Budgets and bids** are in micros. One million micros is one unit of the account's currency.
- **With a shared budget,** money and bids belong to the campaign. The type of budget cannot be changed later.
- **Targeting lists you supply** replace the old list. To add one community, send the full list.
- **An existing bid cap** cannot be removed, because your limits cannot measure an unlimited bid.

## Add images and videos

1. **Find your profile** with `reddit_profiles`. It must already belong to the ad account.
2. **Find the file** with `media_list`. In Adport Cloud, it comes from the [media library](../creative-media.md).
3. **Preview and approve** `reddit_upload_asset` with the profile, type, name, `media_id` and `expected_sha256`.
4. **Wait for Reddit.** Check `reddit_asset_upload_status` with the upload ID and the `resource_receipt` you got back. Reddit can still reject the file at this point.

A file can have up to 50 MiB, and Reddit's own media rules apply. A video also needs an approved poster image.

| Tool | What it does |
| --- | --- |
| `reddit_assets` | Shows images, videos, headlines and buttons in the profile's library |
| `reddit_create_text_asset` | Adds a headline or button text |
| `reddit_import_asset_url` | Imports a file from a public HTTPS address. Use this on the command line |
| `reddit_rename_asset`, `reddit_delete_asset` | Renames or permanently deletes an item |

> [!WARNING]
> The library belongs to the profile and can be shared. Check who else uses an item before you rename or delete it.

## Create a post

A Reddit ad shows a post. `reddit_create_post` creates a text, image, video or carousel post from items that are ready in the library. Comments are off by default.

Creating a post does not create an ad. Follow its progress with `reddit_post_job`, and see finished posts, also those without an ad, with `reddit_posts`.

## Edit the copy of an ad

Existing posts are never edited, because several ads can share one. You make a copy instead.

1. **Make a copy** with `reddit_stage_post_copy` and the new headline or text. Media, comments and other settings are kept.
2. **Check the result** with `reddit_post_job`, then `reddit_posts`.
3. **Use it in the ad** with `reddit_update_ad`. This is a second approval.

The ad keeps its status, but Reddit may review it again. If a post has a format or field that Adport cannot copy, the copy is refused.

## Technical details

<!-- accordion -->

### How changes are checked

Adport checks that the ad, ad group and campaign belong together and to your account. Afterwards, it compares the ID, status, money, dates and targeting with your request.

- **Bids with a shared budget:** pass empty bid fields so the ad group uses the campaign's values.
- **Unknown targeting:** if an ad group has targeting that Adport does not support, the update is refused so nothing is reset.
- **Audiences** in the targeting must already be available to the account.
- **Archiving** changes the item's status. Reddit has no way to delete it.

### Long lists

Pass `next_cursor` to get the next page. Some targeting lists have no pages. If one is cut off, Adport says so, and you need a narrower filter.

### Uploads

- **Reddit fetches the file from a link.** When applying the change, Adport checks the file again and creates a private link that is valid for one hour. The preview does not show it.
- **`DUPLICATE_ASSET`** can mean that the file was already in the library. Do not delete it because of this message.
- **`reddit_import_asset_url`** approves the address, not the content behind it. Use `reddit_upload_asset` when the exact file matters. It needs a media library that Reddit can reach, so local files do not work.

### Receipts

A `resource_receipt` is valid for 24 hours and only for the same account, profile and job. If the app's secret changes, old receipts stop working. Adport also checks each time that the profile still belongs to the account.

### Reddit's API

Posts use `profiles/{profile_id}/structured_posts/jobs`. Reddit's older way to create posts is deprecated and removed in v4.

### What was tested

Automated tests cover these tools. On a real account, only reading campaigns and reports and a preview without changes have worked so far. Creating and editing ad groups, ads, media and posts still needs a live check.

Source: [Reddit v3 API definition](https://ads-api.reddit.com/api/v3/openapi.json), read on 2026-11-03.

<!-- /accordion -->
