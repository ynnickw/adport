# TikTok Ads change history

See who changed what in your TikTok ad account and when. The list includes changes made in TikTok Ads Manager, by other apps and by Adport.

```prompt
What changed in my TikTok ad account in the last seven days, and with which tool?
```

```prompt
The cost per conversion of my campaign "Spring" jumped on Tuesday. Check the change history for the days before.
```

## What you see

`tiktok_change_history` returns one line per change, newest first:

| Field | Example |
| --- | --- |
| `time` | 2026-12-25 15:20, in the time zone of the ad account |
| `by` | The email address of the person. TikTok hides most of it |
| `with` | Where the change was made, such as Marketing API |
| `change` | Budget changed |
| `object`, `id` | The campaign, ad group or ad. TikTok returns no names |
| `before` and `after` | 50.00 USD and 20.00 USD |

## Narrow it down

- **Dates:** the last seven days, unless you pass `since` and `until`. Both days are included.
- **Place:** pass `campaign_id`, `ad_group_id` or `ad_id`. A campaign includes its ad groups and ads, except deleted ones.
- **Kind:** `status`, `budget`, `bidding` or `targeting`.
- **Length:** up to 28 days at a time.

## Technical details

<!-- accordion -->

### Long lists

You get 50 changes at a time, or up to 200 with `limit`. If `truncated` is true, pass `next_cursor` to read on. Changes that arrive in the meantime do not move the list.

### When the list is not ready

TikTok prepares the history as a file, which can take a while. If `changes` is empty and `next_cursor` is set, ask again with that cursor. Adport then picks up the same file.

### TikTok reference

[Change log task](https://business-api.tiktok.com/portal/docs?id=1738811219460097), read on 26 December 2026.

<!-- /accordion -->
