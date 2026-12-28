# TikTok campaigns and creative

Create TikTok campaigns, ad groups and ads, change budgets and targeting, and upload the images and videos you need.

## Create an ad

1. **Create a campaign** with `tiktok_create_campaign`, or choose an existing one.
2. **Find your locations** with `tiktok_search_targeting`. It needs the objective and placement, and for some objectives the promotion type.
3. **Create the ad group** with `tiktok_create_ad_group`. Set the placement, promotion, optimization, budget, bidding and schedule. Schedule times are in UTC.
4. **Choose who posts the ad.** Ads on TikTok need a public TikTok profile that is [linked to your ad account](#tiktok-profiles-and-spark-ads). `tiktok_identities` lists the ones you can use. If TikTok refuses with error `40001`, see [Profile permission recovery](tiktok.md#profile-permission-recovery).
5. **Add the media.** Upload an image or video, or find an existing video with `tiktok_videos`. A carousel also needs music, which you find with `tiktok_music`.
6. **Create up to 20 ads** in one call with `tiktok_create_ads`. It supports standard and Spark ads.

New campaigns, ad groups and ads start paused while that [safety rule](../approving-changes.md#the-default-limits) is on.

> [!NOTE]
> TikTok cannot check a change in advance. The preview compares your request with the current settings, and TikTok can still reject it when you approve.

### Sales, app and lead campaigns

TikTok calls its current campaign type for these goals Upgraded Smart+. From January 1, 2027 it accepts no other type for new sales, app and lead campaigns, except Search campaigns. Adport already creates them this way, with the same tools and steps.

| Goal | `objective_type` | Also needed |
| --- | --- | --- |
| Sales on a website | `WEB_CONVERSIONS` | For products from a catalog, `catalog_enabled: true` and a `catalog_id` in the ad group |
| App installs or returning app users | `APP_PROMOTION` | `app_promotion_type` |
| Leads | `LEAD_GENERATION` | `promotion_target_type` in the ad group: an instant form or a website form |

These campaigns follow some rules of their own:

- **Budget:** each ad group has its own, as before. With `budget_optimize_on: true`, the ad groups share the campaign budget and have none of their own.
- **End date:** every ad group needs one, unless it uses a dynamic daily budget (`BUDGET_MODE_DYNAMIC_DAILY_BUDGET`).
- **Targeting:** `MANUAL` keeps to your settings and is the default. `AUTOMATIC` treats ages, gender, interests and audiences only as suggestions, and TikTok ignores settings such as network, income and device. When you change an ad group to `AUTOMATIC`, the preview names the limits that no longer apply.
- **Call to action:** ads from a TikTok profile and lead ads show the text that TikTok picks for each viewer. Name one in `call_to_action` to always show that text.
- **Images:** there are no single-image ads. Use a carousel with one image.

**Older campaigns of these types** keep running, and you can still change, pause and delete them. TikTok accepts no new ad groups or ads in them from January 1, 2027. Until then, the preview reminds you.

Your ad account must have access to Upgraded Smart+. To check, start a new campaign in TikTok Ads Manager and choose Sales, App promotion or Lead generation. If you still have to choose between a manual and a Smart+ campaign, TikTok has not enabled it for you yet.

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
| `tiktok_update_targeting` | Changes an ad group's targeting, and its targeting mode in Upgraded Smart+ |
| `tiktok_update_ad` | Edits the text or media of an ad. Its status and everything you leave out stay as they are |
| `tiktok_delete_entity` | Deletes one campaign, ad group or ad, with everything inside it |

> [!WARNING]
> New targeting replaces the old list for each setting you supply. To add one location, send the existing locations too. Settings you leave out do not change.

If Adport cannot read the current budget or bid, it rejects the preview.

- **Dates belong to the ad group** at TikTok, not to the campaign.
- **Start time:** it is fixed once it has passed.
- **No end date:** send `end_time: null`. An ad group with a total budget always needs an end date.
- **Delivery hours, languages and ages:** in a manual campaign, TikTok resets these when a change leaves them out. Adport sends the current values again with every change to an ad group, together with app retargeting audiences, automated keywords and deep funnel optimization. The preview names them. Afterwards Adport reads the ad group again and tells you if any other setting differs.
- **Deleting is permanent.** TikTok cannot restore it. Reports keep its past results.
- **Landing pages:** in a manual campaign, TikTok cannot change only the landing page of an ad. Create a new ad and pause the old one. In Upgraded Smart+ you can change it, but TikTok names changed landing pages as a common reason for suspending ad accounts.
- **Upgraded Smart+ ads** can hold several videos or images. `tiktok_ads` shows each ad once, with the ID that the other tools need. Reports list the IDs of the single creatives instead.
- **Some items refused:** in Upgraded Smart+, TikTok can change some items and refuse others. The result lists the refused ones with TikTok's reason.

## Images and videos

| Tool | What it does | Limit |
| --- | --- | --- |
| `tiktok_upload_image` | Uploads an image | 10 MiB |
| `tiktok_upload_video` | Uploads a video | 100 MiB |
| `tiktok_videos` | Searches the video library | |
| `tiktok_image_info`, `tiktok_video_info` | Show details of an image or video | |
| `tiktok_music` | Searches music for carousel ads | |

In Adport Cloud, add the file to the [media library](../creative-media.md) first and use its `media_id`. The library may allow less than the limits above. On the command line, you can use an absolute `file_path`.

A video ad needs a cover image. If you do not choose one in `image_ids`, Adport uses the first cover that TikTok suggests. TikTok may need a few minutes to prepare it after an upload.

TikTok also checks format, dimensions, identity, objective and account limits.

### TikTok profiles and Spark ads

TikTok calls the profile behind an ad its identity, and ads from a profile Spark ads.

- **You need a real profile.** Since 2026, TikTok accepts no invented advertiser name (`CUSTOMIZED_USER`) for new ads that run on TikTok itself. It still works in manual campaigns with a catalog and in ad groups that run only on Pangle or Global App Bundle.
- **The profile must be public** and linked to the ad account. Adport cannot create or link one, so do that in TikTok Ads Manager.
- **A new video** runs only as an ad. It does not appear on the profile.
- **An existing post** is used with `tiktok_item_id`. It can keep its own text, so its card has no text form.

The preview warns you if the profile is private, no longer linked or cannot be used for new videos.

> [!NOTE]
> TikTok can ask a new ad account to verify its owner as soon as it has its first ads, even if they are paused. No ads run until that is done.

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
| Profile check in the preview of a new ad | `GET identity/info` |
| `tiktok_create_ad_group`, `tiktok_create_ads` | `POST adgroup/create`, `POST ad/create` |
| `tiktok_create_campaign` for sales, app and lead goals | `POST smart_plus/campaign/create` |
| All other changes to Upgraded Smart+ | `POST smart_plus/{campaign,adgroup,ad}/{create,update,status/update}` |
| `tiktok_music`, automatic video cover | `GET file/music/get`, `GET file/video/suggestcover` |
| Call to action that TikTok picks | `GET creative/cta/recommend`, `POST creative/portfolio/create` |
| Status tools for ad groups and ads | `adgroup/status/update`, `ad/status/update` |
| `tiktok_delete_entity` | `{campaign,adgroup,ad}/status/update` with `operation_status:DELETE` |
| `tiktok_update_ad` | `POST ad/update` with `patch_update:true` and `creatives` |
| `tiktok_update_targeting`, `tiktok_set_ad_group_schedule`, `tiktok_set_ad_group_budget`, `tiktok_set_ad_group_bidding` | `POST adgroup/update`, then `GET adgroup/get` |
| `campaign_rename`, `ad_group_rename` | `POST campaign/update`, `POST adgroup/update` |
| `tiktok_search_targeting` | `POST tool/targeting/search`, which only reads |
| Upload tools | `file/{image,video}/ad/upload` with an MD5 signature |

### What was tested

Requests are tested against the [official SDK](https://github.com/tiktok/tiktok-business-api-sdk/tree/f809c396520df2d7b201a9ccc5378d822b728ed3), its [saved audience model](https://github.com/tiktok/tiktok-business-api-sdk/blob/f809c396520df2d7b201a9ccc5378d822b728ed3/python_sdk/docs/SavedAudienceCreateBody.md) and [Audience API](https://github.com/tiktok/tiktok-business-api-sdk/blob/f809c396520df2d7b201a9ccc5378d822b728ed3/python_sdk/docs/AudienceApi.md).

On 2026-12-23, these steps were checked live in Adport Cloud with a paused campaign and ad group: create, rename (also with emoji), change the end time and delete. Uploading a video and an image was checked live on the same day.

On 2026-12-24, listing profiles, searching music and the automatic video cover were checked live too.

On 2026-12-25, paused ads from a public TikTok profile were checked live, in a manual and an Upgraded Smart+ campaign:

- **Create:** a video ad with the automatic cover, and a carousel with music.
- **Edit:** name, text and the images of a carousel. In Upgraded Smart+ also the landing page.
- **Delete:** the carousels.

Ads from an existing post have not been verified live.

Upgraded Smart+ requests follow TikTok's API reference as of 2026-12-23. On the same day, these steps were checked live in Adport Cloud with paused items:

- **Website sales:** create a campaign and an ad group, rename both, change budgets, dates, ages and the targeting mode, pause and enable the ad group, delete both.
- **Leads with an instant form:** create a campaign with a shared budget and an ad group, change the budget and the bid, delete both.
- **App installs and catalog sales:** create and delete a campaign. Their ad groups have not been verified live, because the test advertiser has no registered app and no catalog.

<!-- /accordion -->
