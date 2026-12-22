# TikTok catalog videos

Add videos to the products in a TikTok catalog, so that Video Shopping Ads can use them.

## Before you start

- **Access:** the project needs [access to the catalog](tiktok-catalog-lifecycle.md#project-scoped-catalog-access).
- **Catalog type:** only e-commerce catalogs with a single country work.
- **Not the same as your ad videos:** catalog videos are separate from the advertiser's [creative library](tiktok-campaign-setup.md#images-and-videos).

| Tool | What it does |
| --- | --- |
| `tiktok_catalog_videos` | Shows videos with status and preview |
| `tiktok_catalog_video_import_context` | Checks your CSV and every SKU in it |
| `tiktok_upload_catalog_videos` | Sends the CSV to TikTok |
| `tiktok_catalog_video_log` | Shows the progress of an upload |
| `tiktok_delete_catalog_video` | Removes one video |

## Add videos

You upload a CSV with links to videos, not the video files themselves. TikTok must be able to open each link while it processes the file.

1. **Prepare the CSV.** Put quotes around several SKUs:

   ```csv
   video_name,video_link,sku_id_list
   Summer clip,https://media.example/summer.mp4,"SKU-001,SKU-002"
   ```

2. **Add it to your project** in the [media library](../creative-media.md), and keep the `media_id` and SHA-256.
3. **Check it** with `tiktok_catalog_video_import_context`, using `account_id`, `bc_id`, `catalog_id`, `media_id`, `expected_sha256` and, in Adport Cloud, `project_id`. Keep `expected_catalog_hash` and `expected_associations_hash`.
4. **Preview** `tiktok_upload_catalog_videos` with the same values. Set `acknowledge_shared_effects`, `acknowledge_possible_delivery` and `acknowledge_async_processing` to `true`.
5. **Check the video and SKU counts,** then approve.
6. **Follow the job** with `tiktok_catalog_video_log` and the returned `feed_log_id`. Then look at the videos with `tiktok_catalog_videos`.

> [!WARNING]
> A new catalog video can appear in catalog ads that are already running. No campaign status or budget changes.

### Requirements

| What | Limit |
| --- | --- |
| CSV file | 50 MiB, 5,000 rows and 5,000 different SKU links |
| SKUs per video | 1 to 20, all with `ad_creation_eligible: AVAILABLE` |
| Video size | 100 MB |
| Length for TikTok placement | 5 to 60 seconds |
| Format for TikTok placement | 16:9 from 960×540, 1:1 from 640×640, 9:16 from 540×960 |
| Bitrate for TikTok placement | More than 516 kbps |

The CSV check does not open the videos. TikTok checks them during processing. It runs one file at a time, so wait for the last upload to finish.

### Optional columns

You can add `category`, `brand`, `creator`, `video_type`, `description`, `landing_page_url` and `custom_label_0` to `custom_label_4`. The name and the first five optional columns can have up to 500 characters. Adport rejects longer text, because TikTok would replace it with an empty value.

### Copy to the advertiser's library

Set `sync_to_selected_account` and `acknowledge_account_copy: true` to also ask for a copy in the selected advertiser's library. This is off by default. TikTok can ignore the request, so Adport shows it as requested, not as confirmed.

## Browse videos

| Status | Values |
| --- | --- |
| Upload job | `WAITING`, `PROCESSING`, `SUCCESS`, `FAILED` |
| Extraction of a video | `SUCCESS`, `PENDING`, `FAILED` |
| Available for ads | `ACTIVATED`, `DEACTIVATED` |

The three are separate. A finished job does not mean that every video is available for ads.

Pages hold up to 50 videos. Preview links work for six hours. Refresh the gallery to get new ones.

## Remove a video

Choose **⋯ → Remove from catalog** in the gallery, or ask your assistant. `tiktok_delete_catalog_video` needs one `catalog_video_id`, its current hash as `expected_configuration_hash` and `acknowledge_shared_effects: true`.

Existing ads can be affected, and TikTok offers no way to restore the video. Copies in the advertiser's library stay. TikTok documents no way to edit a catalog video or switch it on or off.

## Technical details

<!-- accordion -->

### Lists and IDs

- Catalog video IDs are combined texts, not numbers. The filter `catalog_video_ids` takes up to 50 and ignores pages.
- Text is cut at 1,000 characters per field and marked. The hash covers the full values.
- Missing page information or counts stay unknown.

### How a change is checked

- The catalog, file and SKUs are checked again when you approve. The file is sent unchanged through a temporary private link.
- The preview shows up to 20 rows, with the origin and a fingerprint of each link. Full links stay out of results and history.
- If TikTok does not say whether a catalog has several countries, Adport shows that as unknown and TikTok decides.
- After a removal, Adport confirms that the video is gone. Unclear changes keep their IDs and are not sent again.

### API endpoints

| Tool | Endpoint (v1.3) |
| --- | --- |
| `tiktok_catalog_videos` | `GET /catalog/video/get/` |
| `tiktok_catalog_video_import_context` | `GET /catalog/product/get/` |
| `tiktok_upload_catalog_videos` | `POST /catalog/video/file/` |
| `tiktok_catalog_video_log` | `GET /catalog/video/log/` |
| `tiktok_delete_catalog_video` | `POST /catalog/video/delete/` |

### What was tested

Formats were checked on 2026-11-05 against TikTok's [video workflow](https://business-api.tiktok.com/portal/docs?id=1803654904260674), [CSV upload](https://business-api.tiktok.com/portal/docs?id=1803655037415489), [task log](https://business-api.tiktok.com/portal/docs?id=1803655061642242), [video information](https://business-api.tiktok.com/portal/docs?id=1803655082498050) and [deletion](https://business-api.tiktok.com/portal/docs?id=1803655103069185) references and the [official SDK](https://github.com/tiktok/tiktok-business-api-sdk/blob/f809c396520df2d7b201a9ccc5378d822b728ed3/python_sdk/docs/CatalogApi.md).

Tests use simulated responses. TikTok's CSV template, live uploads and use in Claude and ChatGPT are not yet verified.

<!-- /accordion -->
