# Reddit Ads change history

See who changed what in your Reddit ad account and when. The list includes changes made in Reddit Ads Manager, by partners and by Adport.

```prompt
What changed in my Reddit ad account in the last seven days, and who did it?
```

```prompt
The cost per click of my campaign "Spring" jumped on Tuesday. Check the change history for the days before.
```

## What you see

`reddit_change_history` returns one line per change, newest first:

| Field | Example |
| --- | --- |
| `time` | 2026-12-25 15:48, in the time zone of the ad account |
| `by` | The name of the person, or the Reddit username |
| `with` | The partner business the person belongs to, if any |
| `change` | Ad group changed: goal value |
| `object`, `name`, `id` | The campaign, ad group, ad or audience |
| `before` and `after` | 15.00 EUR and 16.50 EUR |

Settings that one person saved together share a line. Of targeting, only what differs is shown.

## Narrow it down

- **Dates:** the last seven days, unless you pass `since` and `until`. Both days are included.
- **Place:** pass `campaign_id`, `ad_group_id` or `ad_id`. A campaign includes its ad groups and ads.
- **Kind:** `status`, `budget`, `bidding`, `targeting`, `audiences`, `campaigns`, `ad_groups`, `ads` or `account`.

> [!NOTE]
> The history contains the names of people who work in the ad account. Share it only with people who may see them.

## Technical details

<!-- accordion -->

### Long lists

You get 50 changes at a time, or up to 200 with `limit`. If `truncated` is true, pass `next_cursor` to read on. Changes that arrive in the meantime do not move the list.

### Reddit reference

[Ad account history](https://ads-api.reddit.com/docs/v3/), read on 26 December 2026.

<!-- /accordion -->
