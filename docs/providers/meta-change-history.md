# Meta change history

See who changed what in your Meta ad account and when. The list includes changes made in Ads Manager, by other apps and by Adport.

```prompt
What changed in my Meta ad account in the last seven days? Leave out what Meta did itself.
```

```prompt
The cost per purchase of my campaign "Spring" jumped on Tuesday. Check the change history for the days before.
```

## What you see

`meta_change_history` returns one line per change, newest first:

| Field | Example |
| --- | --- |
| `time` | 2026-12-23 05:59, in the time zone of the ad account |
| `by` and `with` | The person or app, and where the change was made, such as Ads Manager |
| `change` | Ad set budget updated |
| `object`, `name`, `id` | The campaign, ad set or ad |
| `before` and `after` | 35.00 EUR and 15.00 EUR |

For targeting and creatives, only what differs is shown.

## Narrow it down

- **Dates:** the last seven days, unless you pass `since` and `until`. Both days are included.
- **Place:** pass `campaign_id`, `ad_set_id` or `ad_id`. A campaign includes its ad sets and ads.
- **Kind:** `status`, `budget`, `bidding`, `targeting`, `dates`, `audiences`, `campaigns`, `ad_sets`, `ads` or `account`.
- **Meta's own events:** billing, ad reviews and first delivery are hidden. `automatic_hidden` says how many, and `include_automatic` shows them.

> [!NOTE]
> The history contains the names of people who work in the ad account. Share it only with people who may see them.

## Technical details

<!-- accordion -->

### Long lists

You get 50 changes at a time, or up to 200 with `limit`. If `truncated` is true, pass `next_cursor` to read on. Changes that arrive in the meantime do not move the list.

### Deleted ad sets

With `campaign_id`, changes to ad sets that were deleted since are left out, because Meta does not list them anymore. Leave the filter out to see them.

### Meta reference

[Ad account activities](https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/activities), checked on 23 December 2026 and with a live ad account.

<!-- /accordion -->
