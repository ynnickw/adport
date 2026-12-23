# Google Ads change history

See who changed what in your Google Ads account and when. The list includes changes made on the Google Ads website, by scripts and automated rules, and by Adport.

```prompt
What changed in my Google Ads account in the last seven days?
```

```prompt
The clicks of my campaign "Spring" dropped on Tuesday. Check the change history for the days before.
```

## What you see

`google_change_history` returns one line per change, newest first:

| Field | Example |
| --- | --- |
| `time` | 2026-12-23 05:36, in the time zone of the ad account |
| `by` and `with` | The email address of the person, and where the change was made, such as Google Ads or Automated rule |
| `change` | Budget changed: amount |
| `object`, `name`, `id` | The budget, keyword, ad or other part that changed |
| `campaign` and `ad_group` | Where it belongs |
| `before` and `after` | 12.00 EUR and 6.00 EUR |

For ad copy, only the headlines and descriptions that differ are shown.

## Narrow it down

- **Dates:** the last seven days, unless you pass `since` and `until`. Both days are included. Google keeps changes for 30 days.
- **Place:** pass `campaign_id` or `ad_group_id`. A campaign includes its ad groups, ads and keywords.
- **Kind:** `campaigns`, `budget`, `ad_groups`, `ads`, `targeting` or `assets`. Keywords are part of `targeting`.

> [!NOTE]
> The history contains the email addresses of people who work in the ad account. Share it only with people who may see them.

## Technical details

<!-- accordion -->

### What Google leaves out

A new change can take up to three minutes to appear. Google does not record every change here. For example, it does not support changes made with Google Ads Editor. The change history on the Google Ads website can show more.

### Deleted keywords

Google does not name a keyword once it is deleted. If the list also contains the moment it was added or removed, Adport takes the name from there. Otherwise you see its ID and "Ad group targeting changed".

### Long lists

You get 50 changes at a time, or up to 200 with `limit`. If `truncated` is true, pass `next_cursor` to read on. Changes that arrive in the meantime do not move the list.

### Google reference

[Change event](https://developers.google.com/google-ads/api/docs/change-event), checked on 23 December 2026 and with a live ad account.

<!-- /accordion -->
