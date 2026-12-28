# Spotify campaign drafts

Build a Spotify campaign as a draft, with audio, images or video, and check it with Spotify before anything runs.

## Build a draft

1. **Create the campaign draft** with `spotify_create_campaign_draft`.
2. **Add an ad set** with `spotify_create_draft_ad_set`. Targeting needs `placements`. A lifetime budget needs an end time.
3. **Upload media** if you need it. See [Upload media](#upload-media).
4. **Add an ad** with `spotify_create_draft_ad`.
5. **Check the draft.** Read the campaign's current `draft_hierarchy_version`, then pass it to `spotify_validate_draft`. Spotify checks the draft without publishing it.

You can save incomplete drafts and finish them later. Amounts are whole micros: `5000000` is 5 units of the account's currency.

## Edit a draft

| Tool | What it does |
| --- | --- |
| `spotify_drafts`, `spotify_get_draft` | Lists drafts, or reads one |
| `spotify_ads` | Shows text and media of published ads or drafts |
| `spotify_ad_sets` | Shows settings of published ad sets |
| `spotify_create_draft_from_published` | Copies a published campaign, ad set or ad into a draft |
| `spotify_update_draft_campaign`, `spotify_update_draft_ad_set`, `spotify_update_draft_ad` | Changes only what you supply |

- **Published ads** keep running while you edit a copy as a draft.
- **An existing draft** is not overwritten by a new copy. Read it before you add changes.
- **Lists and nested targeting** you supply replace the old ones.
- **Button languages** use names such as `ENGLISH`. Targeting uses codes such as `en`.

## Publish a draft

> [!WARNING]
> Spotify starts a campaign as soon as it is published, even if the draft says `PAUSED`. Adport therefore blocks `spotify_publish_draft` while your rule to start new campaigns paused is on.

If the person responsible for your limits has decided to allow active launches:

1. **Validate the draft** and note the current version.
2. **Preview the publication** with `acknowledge_active_publication=true`. The preview shows the change to `ACTIVE` and the budgets.
3. **Approve it.** The campaign goes live. If Spotify reports problems with single ads, for example missing app measurement, the result lists them.

Adport never turns the rule off to publish something.

## Upload media

1. **Create an asset** with `spotify_create_asset`. It waits in the status `WAITING_UPLOAD`.
2. **Upload the file** with `spotify_upload_asset`. Use a file from the [media library](../creative-media.md) in Adport Cloud, or a `file_path` on the command line.
3. **Check that it is ready** with `spotify_get_asset`. Spotify can still be processing after the upload.

Files can be up to 50 MiB in Adport Cloud and 100 MiB on the command line. `spotify_assets` shows your audio, images and videos, and `spotify_rename_asset` changes a name. A file cannot be replaced, and Spotify offers no way to delete an asset.

## Find targeting and estimates

| Tool | What it does |
| --- | --- |
| `spotify_ad_categories` | Finds the category of your business |
| `spotify_targeting_options` | Finds artists, genres, interests, languages, playlists and podcast topics |
| `spotify_geo_targets` | Finds countries, regions and cities |
| `spotify_audience_estimate`, `spotify_bid_estimate` | Estimates audience size or bids. The estimates are not binding |

## Delete drafts

Delete from the inside out:

1. **Ads** with `spotify_delete_draft_ads`.
2. **Ad sets** with `spotify_delete_draft_ad_sets`.
3. **The campaign** with `spotify_delete_draft`.

Adport refuses to delete a campaign or ad set draft that still has ads. Otherwise Spotify can leave an ad draft behind that nobody can delete (`Campaign not found for Ad Draft`). Adport cannot repair drafts that are already in this state.

## Audiences

| Tool | What it does |
| --- | --- |
| `spotify_audiences`, `spotify_get_audience` | Lists audiences, or reads one |
| `spotify_audience_datasets` | Lists data sources with web events you can use |
| `spotify_create_audience` | Uses web events, or engagement with your campaigns and ad sets |
| `spotify_create_lookalike_audience` | Finds people similar to an existing audience |
| `spotify_update_audience`, `spotify_delete_audience` | Changes name and description, or deletes an audience |

These tools do not upload customer lists, and they do not add an audience to an ad's targeting.

## Insights and exports

| Tool | What it does |
| --- | --- |
| `spotify_insight_report` | Shows insights for one published ad set. Spotify needs more than 500 delivered impressions |
| `spotify_change_history` | Shows changes in the account in the last 180 days |
| `spotify_create_report` | Requests a CSV export. This needs an approval |
| `spotify_report_status` | Shows whether the export is ready, and its download link |

An export contains campaigns, ad sets or ads of every status unless you choose some. Spotify has no status for paused or stopped ad sets and ads, so they can be missing. Export campaigns if the total has to be complete.

Adport does not download the CSV file for you. A requested export is not finished yet, so check its status.

## Measurement resources

Set up what Spotify needs to measure conversions. These tools do not install code on your website or app, and they send no events.

| Tool | What it shows |
| --- | --- |
| `spotify_measurement_context` | The business behind the account and its shared datasets |
| `spotify_datasets`, `spotify_get_dataset` | Datasets shared with the account |
| `spotify_get_pixel`, `spotify_get_capi_integration` | A Pixel or Conversions API connection |
| `spotify_mobile_apps`, `spotify_get_mobile_app` | Mobile apps |
| `spotify_dataset_diagnostics` | Received activity. Allow at least 20 minutes for new data |

| Tool | What it changes |
| --- | --- |
| `spotify_create_pixel`, `spotify_update_pixel` | Creates a Pixel, or changes its name or domain |
| `spotify_create_capi_integration`, `spotify_update_capi_integration` | Creates a Conversions API connection, or changes its name |
| `spotify_create_dataset`, `spotify_update_dataset` | Groups sources into a new dataset, or changes its name |
| `spotify_remove_dataset_integration` | Moves a source out into a new dataset. The source is not deleted |
| `spotify_create_mobile_app`, `spotify_update_mobile_app` | Registers a mobile app, or changes its details |
| `spotify_set_dataset_sharing`, `spotify_set_mobile_app_sharing` | Shares with the selected account, or stops sharing |

- **Before a change,** read the single resource. Its `configuration_hash` is needed. List results are not enough.
- **Pixel and Conversions API together:** pass the Pixel's `dataset_id` and its hash when you create the connection. Otherwise Spotify creates a new dataset.
- **Automatic matching (AAM)** is off unless you choose the fields and confirm it.
- **Regrouping sources,** removing one or ending sharing can affect measurement. Removing and ending sharing need a confirmation.

For access keys, see [Conversions API credentials](spotify.md#conversions-api-credentials).

## Technical details

<!-- accordion -->

### Validation and publication

Spotify answers with HTTP 400 when a draft is incomplete or invalid. Adport shows its messages, error codes and trace IDs without credentials. A publication is tied to one exact version, compares budgets and bids with your limits, and validates again before it starts.

A published campaign can only be set to `ACTIVE` or `PAUSED`. Spotify's list of values also has `ARCHIVED`, but it rejected that in a live test.

### Uploads

The approval covers the file's SHA-256 checksum, so only that file can be sent. Files above 20 MB are sent in parts. Media is referenced as `media_id` in Adport Cloud.

### Shared measurement resources

Adport reads only what is shared with the selected account. It hides other accounts and app link tokens. It rejects a change of name or settings if another account also uses the resource or if that is unknown. Spotify gives no paging for datasets, so a list with missing or inconsistent totals is not called complete.

`spotify_mobile_apps` continues with `limit`, `offset` and `next_offset`. App registration supports Spotify's current measurement partners, including `SINGULAR`, but does not install their SDK. Pixels and Conversions API connections cannot be deleted here.

### Recover an unfinished creation

A new resource may not be shared with your account yet. Its result includes a `resource_receipt` that is valid for seven days. `spotify_created_measurement` uses it to check exactly that resource without creating it again.

Sharing changes return their own receipt for `spotify_measurement_sharing_status`. It shows only the sharing state and gives no access to the content. Unclear results never lead to an automatic retry.

### What was tested

- **Tested live:** creating and editing drafts, checking a complete audio campaign, ad previews, category and targeting search, and uploads of images and audio.
- **Publication:** one live test showed the forced start. The test campaign was paused right away.
- **Insights:** Spotify accepted only a single ad set and answered HTTP 422 for one with too few impressions.
- **Export:** one was accepted, but it was still `PROCESSING` when last checked.
- **Not verified live:** video uploads, previews inside assistants, and changes to measurement resources.

### Spotify references

Measurement follows Spotify's [v3 OpenAPI](https://developer.spotify.com/reference/ads-api/v3/api.yaml) and its [measurement guide](https://github.com/spotify/ads-agentic-tools/blob/65d6776eef29b51f9e11f33a083845b6e78f5335/skills/measurement-setup/SKILL.md). Where they differ, the OpenAPI wins.

<!-- /accordion -->
