# Set goals and limits

The settings live in `ads-autopilot.json`. Start from [the example](../assets/ads-autopilot.example.json). Keep it in a private folder: it holds account IDs and targets, but never passwords or tokens.

## Ask for these

Read what you can from the account first (currency, time zone, budgets, conversions). Then ask in one message:

1. Which conversion counts as success? How long do people take to buy?
2. What is an order or customer worth, and what is the margin? Turn it into a goal with `ads_math.py breakeven`.
3. What is the monthly budget for each account?
4. Which campaigns must never be touched?
5. Should the autopilot watch, propose, or make some changes itself?

## Fields

| Field | Meaning |
| --- | --- |
| `mode` | `watch`, `propose` or `bounded` |
| `paused` | Kill switch. `true` blocks every change |
| `goal` | `metric` (`cpa` or `roas`), `target` and `break_even`. An account can have its own `goal` |
| `conversion_lag_days` | Days to leave out at the end of a range |
| `accounts` | Provider, account ID, currency, time zone, budget. Anything not listed is off limits |
| `accounts[].min_evidence_spend` | Spend needed before a result counts, for example three times the target CPA |
| `protected` | IDs of campaigns, ad groups or ads that must not change |

## Bounded mode

Only suggest this when tracking is verified and the owner has already approved several similar proposals. Start with cuts and pauses. Add increases later, if at all.

| Field | Meaning |
| --- | --- |
| `approved_by`, `approved_on`, `expires_on` | Who approved it and for how long, at most 90 days |
| `allow` | Any of `pause_ad`, `pause_ad_group`, `pause_keyword`, `decrease_budget`, `increase_budget`. Nothing else can be pre-approved |
| `max_decrease_pct`, `max_increase_pct` | Largest single step, at most 25% |
| `max_weekly_increase` | How much all daily budgets of one account may grow in 7 days, in its currency |
| `max_actions_per_day` | Changes in any 24 hours, across all accounts |
| `cooldown_days` | Days before the same item may change again |

Before you write a `bounded` section:

1. Show the limits as sentences. Include the worst case, for example "up to three pauses a day, budgets down by at most 20%, nothing goes up".
2. Ask the owner to reply with their name and a clear yes to those limits. Do not fill in `approved_by` on your own.
3. Run `guard.py validate` and show the result.

Starting, creating or deleting campaigns, and changing bidding, targeting, tracking or billing always need a person.

## Set the hard limits too

The guard is a check that the agent runs. It cannot stop an agent that skips it. Set limits where the agent cannot change them:

- **Adport:** Settings, then Policies: largest budget change, highest daily budget, protected accounts. Give view-only access for `watch`.
- **Ad platform:** an account spending limit where the platform has one.
- **Your assistant:** keep its confirmation for write tools on in `watch` and `propose` mode.

## Turn it off

Set `paused` to `true`, stop the schedule, or remove the connection. Any one of these is enough.
