# Pinterest budgets

Choose between a fixed daily budget, an average daily budget and a lifetime budget, and know what your spending limits do in each case.

## Choose a budget type

| Type | What it means |
| --- | --- |
| Fixed daily | The configured amount is a daily cap. This is the default |
| Average daily | Spend varies from day to day around the amount |
| Lifetime | One amount for the whole campaign. Needs an end time |

> [!WARNING]
> With an average daily budget, Pinterest can spend more than the amount on one day. It aims for at most 125%, but this is a target, not a guaranteed maximum.

Adport's [budget limits](../approving-changes.md) check the amount you configure. They do not cap what Pinterest spends on a single day, and Adport does not monitor spend in real time.

## Create a campaign with an average budget

`pinterest_create_campaign` uses `daily_budget_mode: "FIXED"` unless you change it. For an average budget, add these fields to the usual account, name and goal:

```json
{
  "budget_type": "DAILY",
  "daily_budget_mode": "AVERAGE",
  "budget_micros": 5000000,
  "acknowledge_variable_daily_spend": true
}
```

The new campaign starts paused under the default limits. A lifetime budget cannot use the average mode. This only sets the budget: it does not set up a full Performance+ campaign, bidding, targeting, ad groups or ads.

## Change a budget

1. **Read the budget.** `pinterest_campaign_budget_context` returns the amount, the currency, the mode and a `context_hash`.
2. **Choose the tool** from the table below.
3. **Review the preview.** It says **Configured daily average** or **Fixed daily cap**. Then approve.

| You want to | Tool |
| --- | --- |
| Change the amount of a fixed daily or lifetime budget | `pinterest_set_budget` |
| Change an average budget, or switch between fixed and average | `pinterest_set_campaign_daily_budget` |
| Change the budget of an ad group in a campaign without CBO | `pinterest_set_ad_group_budget` |

`pinterest_set_campaign_daily_budget` needs the hash as `expected_context_hash` and a `daily_budget_mode`. Leave out `budget_micros` to keep the amount. If the old or new mode is average, also send `acknowledge_variable_daily_spend: true` and `acknowledge_averaging_reset: true`.

## How averaging works

Pinterest averages spend from Sunday to Saturday. The period is shorter if the campaign starts, is edited, is unpaused or ends early.

Editing the budget can start a new period without counting what was already spent. On the day of an edit, Pinterest can spend parts of both the old and the new amount.

## Technical details

<!-- accordion -->

### What the budget reading tells you

The result separates fixed daily, average daily, lifetime, budgets on ad groups, unclear caps and a daily mode that Pinterest did not confirm. If Pinterest does not report the mode, Adport does not assume "fixed". The account's currency must be confirmed. Adport never assumes one or converts to cents.

### When a mode change is possible

The campaign must be editable, use CBO and have exactly one positive daily cap with a confirmed mode. A request that changes nothing is rejected. Pinterest can still refuse a mode change.

Status, schedule, goal, bids, targeting and ad groups stay as they are. Adport sends only the changed budget fields, then reads the campaign again to compare. Tracking URLs are left out of the result.

### If the result is unclear

Pinterest can answer HTTP 200 and still reject a single item. Adport reports that as a failure and keeps the IDs and error codes. It never repeats an unclear change. Pinterest has no lock, so check the campaign first.

### What was tested

On one EUR test account, live checks covered creating an average budget of €5, raising it to €6, switching modes and archiving. The campaign stayed paused and had no ads. Pinterest rejected a smaller step of €0.50 with code `4042`. Adport does not turn that into a general minimum.

Tests inside Claude and ChatGPT and a full Performance+ setup have not been verified.

### Pinterest references

Checked on 2026-11-06 against Pinterest's [OpenAPI 5.28.0](https://github.com/pinterest/api-description/blob/51aca009f10a90283ccdf3956d509fc995ebac23/v5/openapi.json), [campaign creation guide](https://developers.pinterest.com/docs/work-with-ads/create-campaigns-and-ad-groups/) and [budget explanation](https://help.pinterest.com/en-gb/business/article/set-up-campaign-budgets).

<!-- /accordion -->
