# Meta Ads

Covers Facebook, Instagram, Messenger, Threads and the Audience Network. With Adport, use `meta_insights`. Without a connector, ask for an Ads Manager export with the fields named below.

## 1. Can the data be trusted?

- **Which result?** Purchases, leads and installs are different action types. Name the one you use. Adport's `report` counts purchases only, so read leads with `meta_insights`.
- **Which window?** Write the attribution setting next to the number. A result from a 7-day click and 1-day view window cannot be compared with a click-only result.
- **Is the pixel healthy?** List pixels with `meta_list_pixels`. Compare Meta purchases with the shop for the same days. Meta can count a sale that Google counts too.
- **Pixel and Conversions API together** need the same event ID, or sales count twice.

## 2. What ran, and where?

Pull these for two equal periods:

| Question | Level | Fields or breakdowns |
| --- | --- | --- |
| What cost what? | `campaign`, then `adset` | `spend`, `impressions`, `reach`, `frequency`, `actions`, `action_values` |
| Which ad did it? | `ad` | the same, plus `inline_link_clicks`, `inline_link_click_ctr` |
| Which app and place? | `adset` | `breakdowns: ["publisher_platform", "platform_position"]` |
| Which people? | `adset` | `breakdowns: ["age", "gender"]` |

Use link clicks, not all clicks. All clicks include likes and profile taps.

A cheap placement is not a good one. Check conversions before you move money. Low cost in the Audience Network with no sales is a common leak.

## 3. Who owns the budget?

- **Campaign budget** (Advantage+ campaign budget): Meta moves money between ad sets. Judge the campaign, not each ad set.
- **Ad set budget:** each ad set has its own.

Change the budget on the object that owns it. `meta_list_campaigns` and `meta_list_ad_sets` show which one that is.

## 4. Is the creative worn out?

It takes three signals together, on the same ad and audience:

1. Frequency rises.
2. Link click rate falls against the ad's own first weeks.
3. Cost for each result rises.

High frequency alone is not fatigue. Retargeting and small audiences run high by nature. If CPM rose and the click rate held, the auction got more expensive and a new image will not help.

When it is fatigue, start new ads next to the old one and pause the old one once a new one works. Change the idea or the first seconds, not the button color.

## 5. Too many pieces?

- An ad set usually needs about 50 results in a week to leave the learning phase. Many small ad sets rarely get there. Combine them.
- Large edits to budget, targeting, creative or the optimization event can start learning again. Do not judge the days after one.
- An ad that gets almost no spend in an ad set has not lost a test. It was not tested.

## 6. Leads

Cheap leads can be expensive customers. Ask how many became customers for each campaign. If nobody knows, that is the first finding. Fixes to try, one at a time: the higher-intent form, one qualifying question, or a landing page.

## Changing things

| Goal | Adport tool | Watch out for |
| --- | --- | --- |
| Daily or lifetime budget | `meta_set_budget`, `meta_set_lifetime_budget` | Values are in cents. Use the object that owns the budget |
| Pause or start | `meta_set_campaign_status`, `meta_set_ad_set_status`, `meta_set_ad_status` | Keep one ad running in each active ad set |
| Targeting | `meta_update_targeting` | Restarts learning. Check the size with `meta_delivery_estimate` |
| New ad | `meta_create_link_creative`, `meta_create_ad` | Creatives cannot be edited. Create a new one |
| New campaign | `meta_create_campaign`, `meta_create_ad_set` | Housing, jobs, credit and politics need a special ad category |

Raise budgets in steps of 20% or less, and wait a few days between steps.

## Tracking links

Put parameters in the ad's **URL parameters** field:

```
utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.name}}&utm_id={{campaign.id}}&utm_content={{ad.id}}&site={{site_source_name}}
```

Names are fixed when the ad is first published, so use IDs for anything you want to join later. Editing parameters on a live ad can start the learning phase again.
