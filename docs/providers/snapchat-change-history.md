# Snapchat Ads change history

See who changed what in your Snapchat ad account and when. The list includes changes made in Snapchat Ads Manager, by other apps and by Adport.

```prompt
What changed in my Snapchat ad account in the last seven days, and who did it?
```

```prompt
Swipes of my campaign "Spring" dropped on Tuesday. Check the change history for the days before.
```

## What you see

`snapchat_change_history` returns one line per change, newest first:

| Field | Example |
| --- | --- |
| `time` | 2026-12-25 15:48, in the time zone of the ad account |
| `by` and `with` | The email address of the person, and the app they used |
| `change` | Ad squad changed: bid |
| `object`, `name`, `id` | The campaign, ad squad, ad or creative |
| `before` and `after` | 0.85 EUR and 0.90 EUR |

## Narrow it down

- **Dates:** the last seven days, unless you pass `since` and `until`. Both days are included.
- **Place:** pass `campaign_id`, `ad_squad_id`, `ad_id` or `creative_id`. A campaign includes its ad squads and ads, but not their creatives.

> [!NOTE]
> The history contains email addresses of people who work in the ad account. Share it only with people who may see them.

## Technical details

<!-- accordion -->

### Long lists

You get 50 changes at a time, or up to 200 with `limit`. If `truncated` is true, pass `next_cursor` to read on. Changes that arrive in the meantime do not move the list.

### Large accounts

Snapchat keeps a separate log for each campaign, ad squad, ad and creative. Adport reads the logs of those that were updated in your period. If there are more than 200, it asks you for a later `since` or one campaign.

### Deleted objects

Snapchat does not list deleted objects, so their changes are missing from the list.

### Snapchat reference

[Audit logs](https://developers.snap.com/api/marketing-api/Ads-API/audit-logs), read on 26 December 2026.

<!-- /accordion -->
