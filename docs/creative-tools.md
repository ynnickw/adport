# Creative tools

These tools show your ads with their images, videos and text, and prepare edits. Every edit needs a preview and your approval.

In clients that support MCP Apps, such as ChatGPT and Claude, ads and media appear as a gallery. With read-only access, the gallery has no edit forms.

## What you can edit

| Platform | See ads and media | Change |
| --- | --- | --- |
| [Google Ads](providers/google-ads.md) | `google_ads`, `google_assets` | `google_update_responsive_search_ad`, `google_set_ad_status` |
| [Meta](providers/meta-ads.md) | `meta_list_ads`, `meta_list_creatives` | `meta_create_ads`, `meta_create_link_creative`, `meta_create_creative`, `meta_update_ad` |
| [Microsoft Ads](providers/microsoft.md) | `microsoft_ads`, `microsoft_images` | `microsoft_update_responsive_search_ad`, `microsoft_upload_image` |
| [TikTok](providers/tiktok-campaign-setup.md) | `tiktok_ads`, `tiktok_videos` | `tiktok_update_ad`, `tiktok_upload_image`, `tiktok_upload_video` |
| [LinkedIn](providers/linkedin-creatives.md) | `linkedin_creatives`, `linkedin_get_sponsored_post` | `linkedin_update_text_ad`, `linkedin_update_sponsored_post` |
| [Pinterest](providers/pinterest-pins.md) | `pinterest_ads`, `pinterest_pins` | `pinterest_update_ad`, `pinterest_update_pin` |
| [Reddit](providers/reddit-campaign-setup.md) | `reddit_ads`, `reddit_posts`, `reddit_assets` | `reddit_create_post`, `reddit_update_ad` |
| [X](providers/x-creatives.md) | `x_draft_tweets`, `x_media_library`, `x_published_posts` | `x_update_draft`, `x_update_media_library`, `x_rename_published_post` |
| [Snapchat](providers/snapchat-campaign-setup.md) | `snapchat_creatives` | `snapchat_update_creative` |
| [Spotify](providers/spotify-campaign-setup.md) | `spotify_ads`, `spotify_assets` | `spotify_update_draft_ad` |
| [Apple Ads](providers/apple-campaign-setup.md) | `apple_ads`, `apple_creatives` | `apple_update_creative`, `apple_update_ad` |

## What happens to a running ad

Platforms treat edits differently.

| Platform | Effect of an edit |
| --- | --- |
| Google Ads | You change the text of the ad. Pinned positions and the status stay |
| Meta | A creative cannot be edited. Create a new one and attach it. A running ad keeps running and can be reviewed again |
| Microsoft Ads | You change the text of the ad. Pinned positions stay |
| Snapchat | New text affects every ad that uses the creative and starts a review. The preview lists the ads |
| Reddit | An edit creates a new post. Attaching it to the ad is a second change |
| Spotify | An edit creates a draft. Publishing it is a second change |
| X | You edit drafts. For a published post, only its name can change, not the text |
| Pinterest | You change the settings of the ad. The text of a Pin is edited separately |

> [!WARNING]
> An ad's status does not depend on its campaign. An enabled ad in an enabled campaign can start spending as soon as the platform approves it.

## Technical details

<!-- accordion -->

### Next page

Galleries show **Next page** when the platform returned more results. It keeps the account, project, filters and page size.

`google_assets` sorts by asset ID. Pass `next_cursor` as `after_asset_id` with the same filters and limit. The list reads current data, so it can change between pages.

### Planning tables

Forecasts, such as LinkedIn bid and supply estimates, appear as tables with their units. Unavailable values are marked. Long tables are split into pages of 100 rows without a new request.

### Partial results

Microsoft can apply only part of a batch. The error then lists the IDs that worked, so check them before you try again.

### How the gallery is isolated

The gallery shows content from ad platforms without running it. It loads media only from your project's storage and the platforms' own media servers, and every action stays bound to the account and project it was opened with.

<!-- /accordion -->
