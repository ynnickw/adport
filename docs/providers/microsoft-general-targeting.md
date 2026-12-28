# Microsoft Ads targeting

See and change who a campaign or ad group reaches: location, schedule, device, age and gender. Each change is previewed first.

## Change targeting

1. **Read the campaign or ad group.** `microsoft_targeting_context` returns its targeting, where each setting comes from, and a `context_hash`.
2. **Preview one change.** Call `microsoft_update_targeting` with the same `target`, the hash as `expected_context_hash`, `acknowledge_delivery_effects: true` and one `change`.
3. **Compare the targeting before and after,** then approve it. If the targeting changed since you read it, Adport rejects the change.

The `target` is a campaign or an ad group:

```json
{
  "type": "AdGroup",
  "campaign_id": "CAMPAIGN_ID",
  "ad_group_id": "AD_GROUP_ID"
}
```

For a campaign, use `"type": "Campaign"` and only the `campaign_id`.

> [!WARNING]
> Targeting cannot be paused. On a running campaign, edits and removals can take effect immediately. With [paused creation](../approving-changes.md) on, you can only add targeting to a paused campaign or ad group.

## Ad groups replace campaign settings

An ad group's own setting replaces the campaign's setting of the same type. The two are not combined.

- **Locations, excluded locations and radius targets count as one group.** If you add just one of them to an ad group, it stops using all of the campaign's locations. For example, excluding one country in an ad group can remove the campaign's limit to another country.
- **Schedule and devices** are replaced separately. If you remove an ad group's last time window, or all its devices, the campaign's settings can apply again.
- **Without any setting** at either level, that type adds no limit.

In the results, `effective: false` marks a setting that is replaced or does not apply. `effective: true` shows which setting is used, not that the ads are running.

## What you can change

| `change.action` | What it does |
| --- | --- |
| `add` | Adds up to 1,000 `targets` to an ad group, or up to 100 to a campaign. Existing ones stay |
| `set_bid` | Changes the bid adjustment of one target. Needs `criterion_id`, `criterion_type` and `bid_adjustment_percent` |
| `remove` | Removes targets by their `criterion_ids`, with the same limits |
| `set_location_intent` | Chooses who counts as being in a location. Needs `criterion_id` and an `intent_option`: `PeopleIn`, or `PeopleInOrSearchingForOrViewingPages` (the default) |
| `set_schedule_clock` | Chooses whose clock the schedule follows, with `use_searcher_time_zone` |

You can only edit settings that belong to the level you selected. To change an inherited setting, select the campaign.

### Locations

Locations can be included or excluded. `microsoft_geo_locations_file` returns a link to Microsoft's current list of location IDs and shows when the link expires. A radius is a whole number of `Miles` or `Kilometers`.

The location intent cannot be removed. Set it back to the default instead.

### Bid adjustments

An adjustment is a percentage in whole numbers: `20` means 20% more and `-20` means 20% less. It is not a multiplier such as `1.2`, and not an amount of money.

| Target | Range |
| --- | --- |
| Most types | -90 to 900 |
| Devices | -100 to 900. `-100` excludes the device |

With automated bidding, Microsoft can treat an adjustment as a signal only. If Microsoft returns no value, Adport shows **Not reported** and does not assume zero.

### Devices

Computers, smartphones and tablets are always added or removed together. At least one of them must stay included.

### Schedule

- **Times:** quarter hours, written as `Zero`, `Fifteen`, `Thirty` or `FortyFive`. A window can end at `24:00`.
- **Overnight windows:** split them at midnight.
- **Limits:** at most seven windows a day and 49 a week, without overlap.
- **Changing hours:** a window cannot be edited. Remove it and add a new one in two approvals. Pause the campaign first if the gap could show your ads more widely.
- **Clock:** the schedule follows either the searcher's local time or the ad account's time zone. An ad group's clock only matters if the ad group has its own schedule.

## Technical details

<!-- accordion -->

### What is read

The tool covers seven types: Age, Gender, Device, DayTime, Location, LocationIntent and Radius. Use `criterion_types` to filter them. Other types are neither shown nor changed.

- **Pages:** `page_size` is 50 by default and at most 200. **Load more** only works while the account, target, filters and settings stay the same.
- **Limit:** up to 20,000 targets per campaign or ad group.

### How a change is checked

Each approval sends one request to Microsoft. There is no way to replace a whole schedule in one step. Afterwards, Adport reads the full targeting again and compares it, including inherited settings, status, budgets and the account's time zone.

If the result is partial or unclear, Adport keeps the IDs it knows and does not try again. Read the targeting again before the next change. Microsoft offers no lock against changes made at the same time.

### Schedule clock

The clock follows Microsoft's `AdScheduleUseSearcherTimeZone` setting. Adport does not use the campaign's old `TimeZone` field. If the clock or time zone is unknown, changes that depend on it are rejected.

Microsoft calls the bid field `BidMultiplier.Multiplier`, although it holds a percentage.

### Older campaign tools

These still work, but only for campaigns. The newer pair above also shows inheritance and detects changes made in between.

| Tool | What it does |
| --- | --- |
| `microsoft_campaign_targets` | Reads one type of target |
| `microsoft_add_campaign_targets`, `microsoft_remove_campaign_targets` | Adds or removes targets |
| `microsoft_set_campaign_target_bid` | Changes a bid adjustment |
| `microsoft_set_campaign_location_intent` | Sets the location intent |

### Not covered

[Audience targeting](microsoft-audiences.md) has its own tools. Device exclusions for Performance Max, video and connected TV devices, profiles, placements and topics are not covered. You can exclude locations, and devices through a bid adjustment, but not ages or genders.

In Adport Cloud, set **Tool access** to **Full** for these tools.

### What was tested

On a paused test campaign, these worked with the older campaign tools: creating, editing and removing schedules, creating and removing device, age, gender and radius targets, and changing the location intent. Microsoft's errors 2957 and 2965 confirmed the rules for devices and location intent.

Including and excluding locations was only covered by automated tests in that check, not on a live account. The newer tools are tested live only with a paused ad group without ads. This does not prove every type of campaign.

### Microsoft references

[Targeting guide](https://learn.microsoft.com/en-us/advertising/guides/show-ads-target-audience?view=bingads-13), [bid adjustments](https://learn.microsoft.com/en-us/advertising/campaign-management-service/bidmultiplier?view=bingads-13), [devices](https://learn.microsoft.com/en-us/advertising/campaign-management-service/devicecriterion?view=bingads-13), [schedule](https://learn.microsoft.com/en-us/advertising/campaign-management-service/daytimecriterion?view=bingads-13) and [REST SDK](https://github.com/BingAds/BingAds-Python-SDK/blob/4b6fb31cedf75f7067bbd4aafb0a07c9a2f7e22a/openapi_client/api/campaign_management_service_api.py).

<!-- /accordion -->
