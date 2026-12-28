# LinkedIn Ads creative and media

View your LinkedIn ads, create text ads and sponsored content, and upload the images, videos and PDFs they use.

## Look at your ads

| Tool | What it does |
| --- | --- |
| `linkedin_creatives` | Shows the account's ads. Set `include_media` to load the format, headline, text, main image and link of other formats than text ads |
| `linkedin_creative_preview` | Shows one ad the same way |
| `linkedin_get_creative` | Reads one ad and checks its account and campaign |
| `linkedin_get_sponsored_post` | Reads the post behind an ad and every ad that uses it. Needs Page permission |

If LinkedIn does not allow Adport to read an image or detail, the ad is still listed, with a warning.

## Create a text ad

`linkedin_create_text_ad` creates a paused ad, or a draft with `status: DRAFT`, in a campaign of the type `TEXT_AD`. You must confirm that the advertiser is not political.

| Part | Limit |
| --- | --- |
| Headline | 25 characters |
| Description | 75 characters |
| Image | 100×100 pixels, JPG or PNG, at most 2 MB |

`linkedin_update_text_ad` changes only the parts you supply. LinkedIn may review the ad again.

## Create sponsored content

`linkedin_create_sponsored_ad` creates the ad and the post behind it. It supports text, image, video, document, article and carousel ads. For ads with a form, see [lead forms](linkedin-lead-forms.md#create-a-lead-ad).

1. **Upload the media** first, and wait until LinkedIn reports it as `AVAILABLE`.
2. **Choose the campaign.** Its format must match the ad. It can also have no format, except for video and carousel ads. Your Company Page must be the one linked to the campaign.
3. **Preview and approve the ad.** It is created paused.
4. **Activate it** later with `linkedin_set_creative_status`.

> [!WARNING]
> The post is not a private draft. LinkedIn publishes it, so anyone with the link can open it. It does not appear in the organic feed and cannot be reshared.

### Write the post text

Write the text as people should read it. Brackets, asterisks and other special characters need no escaping.

- **Hashtags:** `#coding` becomes a hashtag. `#1` stays plain text.
- **Mentions:** write `@[Devtestco](urn:li:organization:2414183)`. The name must match the name of the Page exactly, or LinkedIn shows it as normal text.

The preview and the edit form show the same text. Mentions keep this form.

### Use a post again

To use the same post in another campaign, call `linkedin_create_reference_ad`. The other ad must be in the same account, and the campaign needs the same organization and format. It creates no second post.

## Change or stop an ad

| Tool | What it does |
| --- | --- |
| `linkedin_rename_creative` | Changes the name only |
| `linkedin_set_creative_status` | Pauses, activates or archives an ad. Activating needs the non-political confirmation |
| `linkedin_delete_creative` | Deletes a draft ad. For other states it sends LinkedIn a deletion request |
| `linkedin_update_sponsored_post` | Changes the text, landing page, button or name of the post |
| `linkedin_archive_sponsored_post` | Archives the post and cancels its ads. This cannot be undone |
| `linkedin_delete_sponsored_post` | Deletes a post for good, once no ad uses it any more |

- **Shared posts:** an edit changes every ad that uses the post, and LinkedIn may review them again. The preview lists all of them.
- **Articles:** you cannot change the article's link, title or media. Create a new ad.
- **Organic posts** used in an ad can be viewed, but not edited here.
- **Pausing** an ad in review can be rejected by LinkedIn.
- **The campaign** has its own status. Activating an ad does not start a paused campaign.

## Upload media

| Tool | File | Limit |
| --- | --- | --- |
| `linkedin_upload_image` | PNG, JPEG or GIF | Depends on the ad format |
| `linkedin_upload_video` | MP4 | 75 kB to 500 MB from your machine, up to 50 MiB in Adport Cloud |
| `linkedin_upload_document` | PDF, up to 300 pages | 100 MB from your machine, 50 MiB in Adport Cloud |

In Adport Cloud, files come from the [media library](../creative-media.md). An upload creates no ad or post.

An accepted upload is not ready yet. LinkedIn processes the file first, so wait for `AVAILABLE`:

| Media | Check it with |
| --- | --- |
| Images | `linkedin_get_library_image` |
| Videos | `linkedin_get_library_video` |
| PDFs | `linkedin_get_document` |

Videos also need the Company Page as `owner_organization`. `linkedin_media_context` returns it. If the campaign uses a different Page, pass its `campaign_id` as well. Without a linked Page, the video upload stops.

## Organize the library

| Tool | What it does |
| --- | --- |
| `linkedin_images`, `linkedin_videos` | Shows the image or video library |
| `linkedin_update_image`, `linkedin_update_video` | Renames, archives or restores a library entry |
| `linkedin_get_image` | Reads one image directly. LinkedIn can refuse this even when the library works |

Archiving hides a file in the library. It does not delete it or pause ads that use it. Adport has no tool to delete media.

## Technical details

<!-- accordion -->

### Permissions for posts

| Action | LinkedIn permission |
| --- | --- |
| Read the full post | `r_organization_social` and a suitable Page role |
| Change a post | `w_organization_social` and a suitable Page role |
| Upload a video | Page `ADMIN` or `DSC` permission, and ads access |

Adport Cloud asks for both when you connect LinkedIn Ads. Older connections do not have them until you connect again. On the command line, your own access token needs them.

The format, text and main image of an ad need only ads access.

### How sponsored ads are created

Adport uses LinkedIn's `createInline` action. The post has `lifecycleState=PUBLISHED`, `visibility=PUBLIC` and `feedDistribution=NONE`.

- **Before:** Adport checks the campaign's organization (`associatedEntity`), the format, and that every file belongs to the account and is `AVAILABLE`. A video must belong to the same organization.
- **After:** it reads the ad and the post again. `PUBLISH_REQUESTED` means LinkedIn is still working on it.
- **If the check fails,** Adport reports the ad and post IDs it knows and does not create anything twice.

A post reused with `linkedin_create_reference_ad` is sent as `content.documentAd.reference` for documents and as `content.reference` for other formats.

### How post edits are checked

`linkedin_get_sponsored_post` accepts an ad ID, or a post ID with its organization. It returns one hash for the content and one for the list of ads that use it. If the text, processing state or list changes before you approve, you need a new preview.

If a post is used by more than 5,000 ads, Adport cannot confirm the list and stops. Archiving sets `adContext.dscStatus=ARCHIVED`. Deleting needs a list that is empty or only has `REMOVED` or `CANCELED` ads. Neither deletes the media.

### Deleting ads

A draft ad, or an ad in a draft campaign, is deleted. Others get the status `PENDING_DELETION`, which is only a request. Ads that are already removed, canceled or pending are rejected. The post and image stay.

### Uploads

- **The file is fixed:** the preview reads it and checks its checksum, but sends nothing to LinkedIn.
- **Videos** are sent in parts of at most 4 MiB. If a step fails, Adport keeps the video ID and does not try again.
- **PDFs:** LinkedIn checks the structure and page count while it processes the file. `name` only labels the file in the preview.
- **Not covered:** captions, custom thumbnails, Office files, and uploads owned by a member. Documents cannot be owned by an organization either.

Uploads return `UPLOAD_ACCEPTED` with `processing_complete: false`.

### Library limits

A lookup of one image or video also finds archived entries and stops with an error after 5,000. `linkedin_update_video` needs the current `library_snapshot_hash`. Expiring preview links do not change it.

### What was tested

| Date | Live result |
| --- | --- |
| 2026-11-03 | An image was uploaded, reached `AVAILABLE` and was renamed in the library. Reading it directly with `linkedin_get_image` returned error 403 |
| 2026-11-04 | A PDF was uploaded and reached `AVAILABLE` |

Reading ad details with API version `202610`, sponsored content, edits to shared posts and the other changes still need a live check.

### LinkedIn references

- [Creatives](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-creatives?view=li-lms-2026-08) and [ad details](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-creatives?view=li-lms-2026-10#retrieve-creative-metadata)
- [Text ads](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/version/text-ads-integrations?view=li-lms-2026-08), [document ads](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/version/document-ads?view=li-lms-2026-08) and [carousel ads](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/version/carousel-ads-integrations?view=li-lms-2026-08)
- [Post text format](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format?view=li-lms-2026-08), [posts](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api?view=li-lms-2026-08), [post fields and buttons](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/post-api-schema?view=li-lms-2026-08) and [campaign formats](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/campaign-objectives?view=li-lms-2026-08)
- [Images](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api?view=li-lms-2026-08), [videos](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api?view=li-lms-2026-08) and [documents](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/documents-api?view=li-lms-2026-08)

<!-- /accordion -->
