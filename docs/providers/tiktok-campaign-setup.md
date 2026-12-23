# TikTok campaigns and creative

Create TikTok campaigns, ad groups and ads, change budgets and targeting, and upload the images and videos you need.

## Create an ad

1. **Create a campaign** with `tiktok_create_campaign`, or choose an existing one.
2. **Find your locations** with `tiktok_search_targeting`. It needs the objective and placement, and for some objectives the promotion type.
3. **Create the ad group** with `tiktok_create_ad_group`. Set the placement, promotion, optimization, budget, bidding and schedule. Schedule times are in UTC.
4. **Choose who posts the ad.** `tiktok_identities` lists the identities you may already use. If TikTok refuses with error `40001`, see [Profile permission recovery](tiktok.md#profile-permission-recovery).
5. **Add the media.** Upload an image or video, or find an existing video with `tiktok_videos`.
6. **Create up to 20 ads** in one call with `tiktok_create_ads`. It supports standard and Spark ads.

New campaigns, ad groups and ads start paused while that [safety rule](../approving-changes.md#the-default-limits) is on.

> [!NOTE]
> TikTok cannot check a change in advance. The preview compares your request with the current settings, and TikTok can still reject it when you approve.

## See what is running

| Tool | What it does |
| --- | --- |
| `tiktok_campaigns` | Lists campaigns with status, budget and objective |
| `tiktok_ad_groups` | Lists ad groups with targeting, budgets, bids and schedule |
| `tiktok_ads` | Shows ads with text, destination and available previews |
| `tiktok_custom_audiences`, `tiktok_saved_audiences`, `tiktok_pixels` | List the audiences, targeting templates and Pixels you can use |

## Change campaigns and ads

| Tool | What it does |
| --- | --- |
| `tiktok_set_campaign_status`, `tiktok_set_ad_group_status`, `tiktok_set_ad_status` | Pause (`DISABLE`) or enable up to 20 items |
| `tiktok_set_budget`, `tiktok_set_ad_group_budget` | Change a campaign's or ad group's budget |
| `campaign_rename`, `ad_group_rename` | Renames a campaign or an ad group. Set `provider` to `tiktok` |
| `tiktok_set_ad_group_schedule` | Changes an ad group's start and end time, in UTC |
| `tiktok_set_ad_group_bidding` | Changes bids or target ROAS. ROAS is a ratio, not an amount |
| `tiktok_update_targeting` | Changes an ad group's targeting |
| `tiktok_update_ad` | Edits the text or media of an ad. Its status and everything you leave out stay as they are |
| `tiktok_delete_entity` | Deletes one campaign, ad group or ad, with everything inside it |

> [!WARNING]
> New targeting replaces the old list for each setting you supply. To add one location, send the existing locations too. Settings you leave out do not change.

If Adport cannot read the current budget or bid, it rejects the preview.

- **Dates belong to the ad group** at TikTok, not to the campaign.
- **Start time:** it is fixed once it has passed.
- **No end date:** send `end_time: null`. An ad group with a total budget always needs an end date.
- **Deleting is permanent.** TikTok cannot restore it, and reports leave out deleted items unless you filter for them. Delete Upgraded Smart+ campaigns in TikTok Ads Manager.

## Images and videos

| Tool | What it does | Limit |
| --- | --- | --- |
| `tiktok_upload_image` | Uploads an image | 10 MiB |
| `tiktok_upload_video` | Uploads a video | 100 MiB |
| `tiktok_videos` | Searches the video library | |
| `tiktok_image_info`, `tiktok_video_info` | Show details of an image or video | |

In Adport Cloud, add the file to the [media library](../creative-media.md) first and use its `media_id`. The library may allow less than the limits above. On the command line, you can use an absolute `file_path`.

TikTok also checks format, dimensions, identity, objective and account limits.

### Spark ads

A Spark ad can take its text from the original post, so its card has no text form. Creating a standard ad does not give you Spark permission or create an identity.

## Saved targeting templates

Save locations, interests, audiences, devices and actions as a template to use again. A template does not change a campaign, budget or delivery.

| Tool | What it does |
| --- | --- |
| `tiktok_saved_audiences` | Lists templates. Up to 100 IDs and 100 rows per page |
| `tiktok_get_saved_audience` | Reads one template |
| `tiktok_create_saved_audience` | Creates a template |
| `tiktok_delete_saved_audiences` | Deletes up to 100 templates. Each needs its current `snapshot_hash` |

- **Templates cannot be edited.** TikTok offers no way to do it, so create a new one.
- **Deleted templates cannot be restored.**
- **Creator and hashtag actions:** the action period is set to zero. The preview shows this.

## Technical details

<!-- accordion -->

### How changes are checked

- Adport checks that every ad group or ad ID belongs to the advertiser before it sends anything.
- Current budgets and bids are read and compared in micros.
- The approval is tied to the file's SHA-256. A file that changed after the preview is rejected.
- For new templates, Adport reads the result again. If it is unclear, look the template up by ID or in a filtered list before you create another.
- All snapshots are checked again before templates are deleted. Success is reported only when a new read shows that they are gone.
- If TikTok's page information is missing or contradictory, Adport marks the list as possibly incomplete.

### API endpoints

| Tools | Endpoint |
| --- | --- |
| `tiktok_ad_groups`, `tiktok_ads`, `tiktok_identities` | `GET adgroup/get`, `GET ad/get`, `GET identity/get` |
| `tiktok_create_ad_group`, `tiktok_create_ads` | `POST adgroup/create`, `POST ad/create` |
| Status tools for ad groups and ads | `adgroup/status/update`, `ad/status/update` |
| `tiktok_delete_entity` | `{campaign,adgroup,ad}/status/update` with `operation_status:DELETE` |
| `tiktok_update_ad` | `POST ad/update` with `patch_update:true` and `creatives` |
| `tiktok_update_targeting`, `tiktok_set_ad_group_schedule` | `POST adgroup/update` |
| `campaign_rename`, `ad_group_rename` | `POST campaign/update`, `POST adgroup/update`, or their `smart_plus` versions for Upgraded Smart+ |
| `tiktok_search_targeting` | `POST tool/targeting/search`, which only reads |
| Upload tools | `file/{image,video}/ad/upload` with an MD5 signature |

### What was tested

Requests are tested against the [official SDK](https://github.com/tiktok/tiktok-business-api-sdk/tree/f809c396520df2d7b201a9ccc5378d822b728ed3), its [saved audience model](https://github.com/tiktok/tiktok-business-api-sdk/blob/f809c396520df2d7b201a9ccc5378d822b728ed3/python_sdk/docs/SavedAudienceCreateBody.md) and [Audience API](https://github.com/tiktok/tiktok-business-api-sdk/blob/f809c396520df2d7b201a9ccc5378d822b728ed3/python_sdk/docs/AudienceApi.md). On 2026-12-23, these steps were checked live in Adport Cloud with a paused campaign and ad group: create, rename (also with emoji), change the end time and delete. Uploading a video and an image was checked live on the same day. Creating, editing and deleting ads has not yet been verified live, because TikTok refused access to the test advertiser's profiles.

<!-- /accordion -->
