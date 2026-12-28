# Google Performance Max

Create Performance Max campaigns and manage their asset groups, images, texts, brand settings and product selection.

## Create a campaign

1. **Collect your material.** You need the assets below and a landing page.
2. **Add images and videos** to your account with `google_upload_image_asset` and `google_create_youtube_asset`. The video must already be on YouTube. Adport does not upload it there.
3. **Preview the campaign** with `google_create_performance_max_campaign`. It creates the budget, the campaign, the brand assets and the first asset group together.
4. **Approve it.** Either everything is created or nothing is. See [Approve changes](../approving-changes.md).

> [!NOTE]
> New campaigns and asset groups start paused by default. If your project requires paused creation, a request for `ENABLED` is changed to paused, and the preview says so.

### Required assets

| Asset | Minimum |
| --- | --- |
| Headlines | 3 |
| Long headline | 1 |
| Descriptions | 2 |
| Landscape image | 1 |
| Square image | 1 |
| Business name | 1 |
| Square logo | 1 |
| Final URL | 1 |

You can write headlines, long headlines, descriptions and the business name directly in the request. Images and logos need the `asset_id` of an asset in your account. Google checks text lengths, image sizes and its ad policies.

### Bidding and options

| Option | What it does |
| --- | --- |
| Maximize Conversions | Can have a target CPA, in micros |
| Maximize Conversion Value | Can have a target ROAS |
| Locations and languages | Languages only apply outside Search. Google Search matches languages itself |
| Brand colors and font | Used in the ads Google builds |
| Audiences and search themes | Signals that guide Google's optimization |
| Product filters | For stores with a linked Merchant Center |

`allow_final_url_expansion` is off by default. If you turn it on, Google can choose other landing pages and write matching text. Turning it off does not stop every kind of automatically created asset.

If you set `location_ids`, the campaign reaches people who are in these places. Set `location_presence_only` to `false` to also reach people who are interested in them. The preview shows which of the two applies.

To change locations, schedules or devices later, see [Targeting](google-targeting.md).

## Edit asset groups

An asset group is not one fixed ad. Google combines its texts, images and videos in many ways.

| Tool | What it reads |
| --- | --- |
| `google_performance_max_context` | Campaign settings, budget, brand and automation settings |
| `google_asset_groups` | The asset groups of a campaign |
| `google_asset_group_context` | One group with all assets, signals and product filters |
| `google_asset_group_creatives` | The texts, images and landing pages of a group, as a preview |

| Tool | What it changes |
| --- | --- |
| `google_create_asset_group` | Adds a complete group to an existing campaign |
| `google_update_asset_group` | Name, landing pages, display paths and tracking |
| `google_update_asset_group_copy` | Replaces the headlines, long headlines or descriptions you supply |
| `google_update_asset_group_assets` | Adds and removes images, videos and other assets |
| `google_set_asset_group_status` | Pauses or enables a group |
| `google_remove_asset_group` | Removes a group, possibly with its links, signals and product filters. Shared assets, the campaign and its budget stay |
| `google_update_performance_max_brand_assets` | Business name and logos of the whole campaign |

> [!WARNING]
> Edits keep the current status, so they affect running ads at once. A change to brand assets affects every asset group in the campaign.

- **Minimum assets:** a group must still have all required assets after your change.
- **Fields you leave out** stay as they are. Empty values clear a field where Google allows it.
- **Texts and images** cannot be edited. Adport adds the new one and changes the link. The old asset stays in your account.
- **Display paths:** `path2` needs a `path1`.

## Guide Google with signals

`google_add_asset_group_signals` adds audiences from your account or search themes. `google_remove_asset_group_signals` removes them. Signals guide the optimization. They do not limit who sees your ads.

These tools upload no customer data and create no audiences.

## Sell products

For stores, link the Merchant Center to Google Ads first. Adport does not make this link, upload products or accept terms. Then supply `merchant.merchant_id`, optionally a `feed_label`, and `listing_filters` to choose the products.

| Kind of group | Needs |
| --- | --- |
| Products only | `assets: []`. Landing pages and brand assets are optional |
| Products with your own assets | All required assets and a landing page on the Merchant Center website |

`google_replace_asset_group_listing_filters` replaces the whole product selection of a group. This changes which products appear in running ads. Your product feed, budget and status stay as they are.

To return to products only, remove all of a group's own assets in one request.

## Not covered

Local Services setup, webpage feeds, retail shared-set bundles, Merchant Center feeds and YouTube uploads need other tools.

## Technical details

<!-- accordion -->

### Hashes against outdated changes

The read tools return separate hashes. Pass the matching one as `expected_*_hash`:

| Hash | Used for |
| --- | --- |
| `campaign_snapshot_hash` | `expected_campaign_hash`, for example to add a group |
| `group_snapshot_hash` | The settings of a group |
| `assets_snapshot_hash` | The assets of a group |
| `signals_snapshot_hash` | `expected_signals_hash` |
| `listing_snapshot_hash` | `expected_listing_hash` |

Adport rejects outdated hashes in the preview and at approval. They do not cover performance, Google's ratings and reviews, or every campaign setting. Google offers no lock, so someone else can still change the account at the same moment.

### Product filter format

The filter is a tree of nodes. Each has a unique `key`, an optional `parent_key` and the type `SUBDIVISION`, `UNIT_INCLUDED` or `UNIT_EXCLUDED`.

- **The top node** has no condition.
- **Other nodes** name a brand, category and level, product type and level, custom attribute and index, item ID, channel or condition.
- **Each subdivision** uses one dimension and level, with different values and exactly one "other" case. Leave out the value for that case.

Adport removes old nodes from the bottom up and adds new ones from the top down, in one request. Retail groups use a `SHOPPING` tree.

### Asset placement

`asset_group.assets` takes an existing `asset_id`, or `text` for `HEADLINE`, `LONG_HEADLINE`, `DESCRIPTION` and `BUSINESS_NAME`. `google_create_text_asset` adds a text to your account without using it.

New campaigns turn on Google's brand guidelines. The business name and logos are then linked to the campaign (`CampaignAsset`), and other assets to the group (`AssetGroupAsset`). In older campaigns without brand guidelines, they stay in the group. A campaign with brand guidelines must have its name and logos before you add a group.

`google_create_campaign` does not create Performance Max campaigns. It points to the tool above. Final URL expansion uses the v25 setting `FINAL_URL_EXPANSION_TEXT_ASSET_AUTOMATION`.

### If something goes wrong

Google checks each change with `validateOnly` in the preview. After creation, Adport reads the campaign and group again. If it cannot confirm them, it returns the IDs it knows and does not create anything again. Reads fail if a group is too large to be read completely. They include drafts.

New asset links are enabled inside the group, but cannot run while the group is paused. Videos are listed by their YouTube ID, without a download link.

### Google references

[Request order](https://developers.google.com/google-ads/api/performance-max/structure-requests), [asset requirements](https://developers.google.com/google-ads/api/performance-max/asset-requirements), [retail asset groups](https://developers.google.com/google-ads/api/performance-max/asset-groups) and the [v25 asset group definition](https://github.com/googleapis/googleapis/blob/492a18f4cccdac9f4fd7d5f5e5bea3db8b64aec0/google/ads/googleads/v25/resources/asset_group.proto).

<!-- /accordion -->
