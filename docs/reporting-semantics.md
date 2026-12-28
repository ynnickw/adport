# Report metrics

Adport puts reports from every platform into the same shape. The numbers still follow each platform's own way of measuring, so check a few things before you compare them.

## Metrics

| Metric | Unit | Notes |
| --- | --- | --- |
| `spend`, `conversion_value` | Account currency | Normal amounts, not micros |
| `cpc`, `cpm`, `cpa` | Account currency | Normal amounts, not micros |
| `impressions`, `clicks` | Count | |
| `conversions` | Count | Can be a fraction on some platforms |
| `ctr` | Percent | Clicks / impressions × 100 |
| `roas` | Ratio | Conversion value / spend. `1` means that the tracked value equals the spend |

Each row also names the `provider`, the `accountId` and the entity with its `level`, `id`, `name` and, if known, `status`.

On Google Ads, Meta, TikTok and Gravity, campaigns, ad groups and ads that were deleted or archived since then still count when they spent money in the period. If Meta refuses to return them, the report says so.

If a platform refuses one of several accounts, the report keeps the other accounts and names the refused one. Totals then leave that account out.

A missing metric stays missing. Adport does not turn it into zero. A ratio without a base is missing too: a campaign without conversions has no `cpa`, and a campaign without spend has no `roas`.

## Currencies

Adport does not convert currencies.

> [!WARNING]
> Never add up money from accounts with different currencies. Group by currency first, or convert outside Adport with a known exchange rate and date.

## Dates

A range such as `2026-11-01..2026-11-30` includes both days. The presets use the current date in UTC. For eBay, Reddit, Snapchat and X, Adport sends exact times, so there they use the current date in the account's time zone:

| Preset | Days |
| --- | --- |
| `today` | The current day |
| `yesterday` | The day before |
| `last_7_days` | The seven complete days before today |
| `last_30_days` | The thirty complete days before today |
| `this_month` | From the first of the month to today |

Adport sends these dates to the platform, which may read them in the account's own time zone. Daily numbers from accounts in different time zones can therefore be shifted. For decisions about a single day, note the account's time zone and use an exact range.

The date picker in the dashboard uses the same presets. It does not filter by hour. The selected range is part of the page address, so you can share it with people in the project.

## Conversions

Each platform decides which conversions it counts: its attribution model, time window, identity rules and delay all differ.

- **Double counting:** Meta and Google can both count the same sale. Adport does not remove the duplicate.
- **Late data:** recent days can still change, because platforms add delayed or modeled conversions.
- **ROAS and CPA:** treat a comparison between platforms as a direction, not as an exact result.

## Before you move budget

Check these points:

1. **Currency:** the accounts match, or you converted them.
2. **Dates:** the range covers complete days in each account's time zone.
3. **Conversions:** the actions and their values mean the same thing.
4. **Attribution:** you know the time windows and whether views count.
5. **Volume:** there is enough data to support the decision.

Then [preview the change](approving-changes.md). Your limits still apply.
