# Google Ads assets and labels

Manage the images, sitelinks and callouts your ads share, and use labels to organize the account.

## Look at your assets

| Tool | What it does |
| --- | --- |
| `google_assets` | Shows the account's library with image previews, extension text and policy status |
| `google_asset_links` | Shows where an asset is used: the whole account, a campaign or an ad group |

## Add an asset

Adding an asset puts it in the library. It does not create an ad and is not shown to anyone until you attach it.

| Tool | What it adds |
| --- | --- |
| `google_upload_image_asset` | A PNG, JPEG or GIF. In Adport Cloud, the file comes from the [media library](../creative-media.md) |
| `google_create_youtube_asset` | A link to an existing YouTube video. It uploads nothing |
| `google_create_extension_asset` | A sitelink, callout or structured snippet |

## Edit and attach

| Tool | What it does |
| --- | --- |
| `google_rename_asset` | Changes the name only |
| `google_update_extension_asset` | Edits the text of a sitelink, callout or structured snippet |
| `google_link_asset` | Attaches an asset. New links start paused by default |
| `google_set_asset_link_status` | Pauses or enables a link |
| `google_unlink_asset` | Removes a link. The asset stays in the library |

These tools cover sitelinks, callouts, structured snippets, ad images and business branding. For complete Performance Max asset groups, see [Performance Max](google-performance-max.md).

> [!WARNING]
> Assets are shared. If you edit a sitelink, every ad that uses it changes, including running ads.

- **Sitelink descriptions** you leave out stay. To clear them, send both as empty text.
- **Text, image and YouTube assets** cannot be edited. Add a new one.
- **Assets cannot be deleted.** Google offers no way to do it, so remove the link instead.

## Labels

| Tool | What it does |
| --- | --- |
| `google_labels` | Lists the account's labels |
| `google_label_context` | Reads one label before you change it |
| `google_label_associations` | Shows what a label is attached to |
| `google_create_label` | Creates a label that is not attached yet |
| `google_update_label` | Changes the name, color or description |
| `google_link_label`, `google_unlink_label` | Attaches or detaches a label on campaigns, ad groups, ads and keywords |
| `google_remove_label` | Deletes the label everywhere it is used |

A label name has 1 to 80 characters, a description at most 200. Labels do not change status, ads or budgets, but reports and automated rules that use them can change.

## Technical details

<!-- accordion -->

### Stale labels

`google_label_context` returns a `snapshot_hash`. Pass it as `expected_label_hash` when you update, remove, attach or detach the label. If someone changed the label in between, Adport rejects the change at the preview and at approval. The hash covers the label itself, not the list of things it is attached to.

### Validation

Google checks every new asset and label change with `validate_only` during the preview. It also decides where an asset may be used. An active link can still be held back by a paused campaign or ad.

Long lists of label assignments say when they are cut off. Labels that a manager account applies to client accounts use a different API and are not covered.

### Google references

[Asset](https://github.com/googleapis/googleapis/blob/master/google/ads/googleads/v25/resources/asset.proto), [AssetOperation](https://github.com/googleapis/googleapis/blob/master/google/ads/googleads/v25/services/asset_service.proto), [CampaignAsset](https://github.com/googleapis/googleapis/blob/master/google/ads/googleads/v25/resources/campaign_asset.proto) and [label service v25](https://github.com/googleapis/googleapis/blob/57aa4dbce5d23b2115b2732b10dcb7ddc8e8698d/google/ads/googleads/v25/services/label_service.proto).

<!-- /accordion -->
