# Microsoft Ads change history

See who changed what in your Microsoft Advertising account and when. The list includes changes made on the Microsoft Advertising website, by automated rules and imports, and by Adport.

```prompt
What changed in my Microsoft Advertising account in the last seven days?
```

```prompt
The clicks of my campaign "Spring" dropped on Tuesday. Check the change history for the days before.
```

## What you see

`microsoft_change_history` returns one line per change, newest first:

| Field | Example |
| --- | --- |
| `time` | 2026-12-23 09:15, in the time zone of the campaign |
| `by` and `with` | The person, and the tool, such as the website, an import or the API |
| `change` | Keyword changed: bid |
| `object`, `name`, `id` | The keyword, ad, budget or other part that changed |
| `campaign` and `ad_group` | Where it belongs |
| `before` and `after` | 0.10 USD and 0.15 USD |

`by` says Microsoft if its system made the change.

## Narrow it down

- **Dates:** the last seven days, unless you pass `since` and `until`. Both days are included.
- **Place:** pass `campaign_id` or `ad_group_id`. A campaign includes its ad groups, ads and keywords. A change to a shared budget only appears in the list for the whole account.
- **Kind:** `campaigns`, `budget`, `ad_groups`, `ads`, `keywords` or `other`, such as extensions and audiences.

> [!NOTE]
> The history contains the email addresses of people who work in the ad account. Share it only with people who may see them.

## Technical details

<!-- accordion -->

### When a change appears

Microsoft needs about one hour before a new change is in the list. Reading the list takes a few seconds, because Microsoft prepares a report each time.

### How lines are put together

Microsoft writes one row for every value. A new ad with three headlines comes as many rows. Adport combines the rows that belong to the same object, person and minute. If one setting changed twice in a minute, you see two lines. Microsoft gives no seconds, so their order can differ.

### Long lists

You get 50 changes at a time, or up to 200 with `limit`. If `truncated` is true, pass `next_cursor` to read on. Changes that arrive in the meantime do not move the list.

### Microsoft reference

[Search campaign change history report](https://learn.microsoft.com/en-us/advertising/reporting-service/searchcampaignchangehistoryreportrequest?view=bingads-13), checked on 23 December 2026 and with a live ad account.

<!-- /accordion -->
