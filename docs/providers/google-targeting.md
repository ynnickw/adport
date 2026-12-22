# Google Ads targeting

See where, when and on which devices a campaign runs, and change it with a preview first.

## Change targeting

1. **Read the campaign.** `google_campaign_targeting` returns its locations, languages, devices and schedule, and a `snapshot_hash` that marks this state.
2. **Preview the change.** Call `google_update_targeting` with the `campaign_id`, the hash as `expected_snapshot_hash`, `acknowledge_delivery_effects: true` and only the fields you want to change.
3. **Approve it.** If the campaign's targeting has changed since you read it, Adport rejects the change. Read it again first.

> [!WARNING]
> New targeting is active immediately, also on a running campaign. Removing the last included location can open the campaign to every country, apart from your exclusions.

## What you can change

| Field | What it does |
| --- | --- |
| `locations.include` | Adds or removes locations with `add_ids` and `remove_ids` |
| `locations.exclude` | Adds or removes excluded locations with `add_ids` and `remove_ids` |
| `languages` | Adds or removes languages. Search campaigns can only remove old ones |
| `ad_schedules` | Replaces the weekly schedule. `[]` removes all time limits |
| `device_bid_modifiers` | Changes the bid adjustment of devices the campaign already has. `0` turns a device off |
| `positive_geo_target_type` | Chooses who counts as being in a location: people there, or also people interested in it |
| `negative_geo_target_type` | The same choice for excluded locations, where the campaign type allows it |

Everything you do not mention stays as it is, including campaign status and budget.

To find location and language IDs, query `geo_target_constant` or `language_constant` with `google_gaql`.

### Schedule

Each time window needs `day`, `start_hour`, `start_minute`, `end_hour` and `end_minute`.

- **Time zone:** the ad account's.
- **Minutes:** 0, 15, 30 or 45. The window ends just before the end time, and `24:00` is allowed.
- **Overnight windows:** split them at midnight.
- **Limits:** at most six windows a day, without overlap.

### Bid adjustments

An adjustment is a multiplier from 0.1 to 10, so `1.2` means 20% higher. It is not an amount of money or a maximum bid. Whether Google uses it depends on the campaign's bidding strategy. If Google has no value, Adport shows **Not reported** and does not assume 1.

## Limits set by Google

| Campaign | Limit |
| --- | --- |
| Search | Accepts no new languages. Google matches the language of your ad, your landing page and the person. Old settings can be removed, but have no effect. `google_create_campaign` rejects `language_ids` |
| Search | Included locations support `PRESENCE` or `PRESENCE_OR_INTEREST`. Excluded locations support `PRESENCE` |
| Performance Max | Languages only apply outside Search |
| All | Single locations, schedules and devices cannot be paused. Remove them, or set a device to `0` |

See [Google's guide to targeting criteria](https://developers.google.com/google-ads/api/docs/targeting/criteria#language_targeting_criteria).

## Technical details

<!-- accordion -->

### Large campaigns

One read covers up to 20,000 relevant entries and returns them in pages. **Load more** only works for the same account, campaign, settings and page size. If the campaign changes in between, start again at the first page.

Radius targets and location groups are listed, but cannot be edited here. Unrelated negatives are left out of the read and are not touched by a change.

### How a change is checked

- Adport checks that each new location and language can still be targeted.
- Google validates the change (`validateOnly`) during the preview and again when you approve it.
- The change is one `googleAds:mutate` request that succeeds or fails as a whole (`partialFailure=false`).
- Afterwards, Adport reads the full targeting, status and budget again and compares them.

If the result is unclear, Adport reports the IDs it knows and does not try again. Check the campaign first. Google offers no lock, so someone else can still change the account at the same moment.

### Schedule changes

A window that already exists keeps its bid adjustment unless you supply a new one. Google cannot edit a window, so a changed one is removed and created again. If a new window has no adjustment, Google uses its default.

### What was tested

The formats were checked against Google's v25 [campaign criterion](https://github.com/googleapis/googleapis/blob/eecf37ae63995d1860eba342cd2922a70ec679f8/google/ads/googleads/v25/resources/campaign_criterion.proto) and [schedule](https://github.com/googleapis/googleapis/blob/eecf37ae63995d1860eba342cd2922a70ec679f8/google/ads/googleads/v25/common/criteria.proto) definitions. On 2026-11-06, live tests used reads and validation-only requests for locations, exclusions, schedules and bid adjustments. No live change was applied in those tests.

<!-- /accordion -->
