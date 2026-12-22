# X Ads direct-media ads

Run an image or video from your X Account Media directly as an ad, without a post. The file must already be in Account Media.

## Create an ad

1. **Find the file** with `x_account_media` and read it with `x_get_account_media`. Keep its `id` as `account_media_id`.
2. **Check it with the line item** in `x_media_creative_context`. Supply `account_id`, `line_item_id`, `account_media_id` and, for display ads, the `landing_url`.
3. **Preview** with `x_create_media_creative`. Pass the same selection, `expected_context_hash` and `acknowledge_active_association: true`.
4. **Review** the file, format, landing page and line item status, then approve.
5. **Check the ad** with `x_media_creatives` or `x_get_media_creative`.

> [!IMPORTANT]
> X creates the ad as active. With the paused-creation rule on, the line item itself must be paused. A paused campaign is not enough.

### What you need

- **Line item:** product type `MEDIA`. It and its campaign must not be drafts.
- **Format:** `PREROLL` or one of X's seven TAP image formats. VAST and unknown formats can be viewed, but not created.
- **Landing page:** required for the objective `WEBSITE_CLICKS`. Other display objectives may use X's default.
- **Preroll** ignores the landing page, so Adport rejects one. Set its link with a [preroll button](x-preroll-ctas.md).

> [!NOTE]
> Account Media is not the media library. The ID from an upload, a library entry or an Adport file does not work here, and Adport cannot turn one into the other.

## View your ads

| Tool | What it does |
| --- | --- |
| `x_account_media` | Shows the files in Account Media |
| `x_get_account_media` | Reads one file |
| `x_media_creatives` | Shows the direct-media ads of one line item |
| `x_get_media_creative` | Reads one ad and returns its hash |

If a file cannot be loaded, the ad is still listed with a warning.

## Remove or replace an ad

1. **Read the ad** with `x_get_media_creative`.
2. **Preview** `x_delete_media_creative` with its `media_creative_id` and `expected_context_hash`.
3. **Approve it.** The file, posts, other ads and all line item settings stay.

An ad cannot be paused or given a new file. To replace one, create the new ad and remove the old one as two separate changes. To delete the file itself, see [Account Media](x-account-media.md).

## Technical details

<!-- accordion -->

### Status after removal

X can still return `entity_status: ACTIVE` for a removed ad. Adport shows **DISASSOCIATED**.

### What the hash covers

The hash covers the file's configuration, the landing page, the line item and campaign settings, and existing ads. Adport reads up to ten pages of 200 ads. If the list is longer, incomplete or contradictory, it does not create the ad. An ad that already exists with the same file is not created again.

X offers no lock, so someone else can still change the account at the same moment.

### Lists and previews

Lists show up to 50 rows per page and continue with **Load more**. Previews only use addresses from X's media servers. Deleted files, missing addresses and VAST or unknown formats have no preview.

### If a result is unclear

Adport keeps the known IDs and does not try again. An error does not prove that nothing was created or removed. Budgets are reported in micros and count towards your limits. Status, budgets, bids and schedules of the line item and campaign stay the same.

### What was tested

Creating and removing ads is tested with example data only and is not confirmed live, or in Claude and ChatGPT. Live reads of Account Media, ads and line items worked but returned empty lists, because the available X account is rejected.

References, checked on 2026-11-06: [Account Media](https://docs.x.com/x-ads-api/creatives/reference#account-media), [Media Creatives](https://docs.x.com/x-ads-api/campaign-management/reference#media-creatives) and the [documentation source](https://github.com/xdevplatform/docs/tree/09e643bc80f16cfbbee3340db214e682daec4e97).

<!-- /accordion -->
