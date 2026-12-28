# OpenAI Ads change history

See what changed in your OpenAI Ads account and when. The list includes changes made in Ads Manager and by Adport.

```prompt
What changed in my OpenAI Ads account in the last seven days?
```

```prompt
Clicks of my campaign "Spring" dropped on Tuesday. Check its change history for the days before.
```

## What you see

`openai_change_history` returns one line per change, newest first:

| Field | Example |
| --- | --- |
| `time` | 2026-12-25 15:48, in the time zone of the ad account |
| `by` | The ID of the person or key. OpenAI returns no names |
| `change` | Campaign changed: daily budget |
| `object`, `name`, `id` | The campaign, ad group, ad, key or data source |
| `before` and `after` | 15.00 EUR and 16.00 EUR |

Of bids and other settings with several parts, only what differs is shown.

## Narrow it down

- **Dates:** the last seven days, unless you pass `since` and `until`. Both days are included.
- **Place:** pass `campaign_id`, `ad_group_id` or `ad_id`. A campaign includes its ad groups and ads.

## Technical details

<!-- accordion -->

### Long lists

You get 50 changes at a time, or up to 200 with `limit`. If `truncated` is true, pass `next_cursor` to read on. Changes that arrive in the meantime do not move the list.

### OpenAI reference

[Audit logs](https://developers.openai.com/ads/api-reference/audit-logs), checked on 26 December 2026 and with a live ad account.

<!-- /accordion -->
