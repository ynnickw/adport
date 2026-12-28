# LinkedIn Ads campaigns and targeting

Create campaigns and campaign groups, change targeting, bids and budgets, and plan with LinkedIn's own estimates before you spend.

## Manage campaigns and groups

Every campaign belongs to a campaign group. Choose an existing group, or create one first.

| Tool | What it does |
| --- | --- |
| `linkedin_list_campaigns`, `linkedin_list_campaign_groups` | Lists campaigns and groups, including inactive ones |
| `linkedin_get_campaign`, `linkedin_get_campaign_group` | Reads all settings of one campaign or group |

| Tool | What it changes |
| --- | --- |
| `linkedin_create_campaign` | Creates a paused campaign in a group. It creates no ads or lead forms |
| `linkedin_create_campaign_group` | Creates a group as a draft |
| `linkedin_update_campaign`, `linkedin_update_campaign_group` | Name, start and end. A date you leave out stays |
| `linkedin_set_campaign_schedule` | Only the start and end of a campaign. An end can be moved but not removed |
| `campaign_rename` | Only the name of a campaign. Set `provider` to `linkedin` |
| `linkedin_set_campaign_status`, `linkedin_set_campaign_group_status` | Status. A group's status affects every campaign in it |
| `linkedin_set_budget` | An existing daily or total campaign budget |
| `linkedin_set_campaign_group_budget` | An existing total budget of a group |
| `linkedin_set_bid` | The bid amount, not the bidding strategy or pricing model |
| `linkedin_delete_campaign`, `linkedin_delete_campaign_group` | Deletes a draft, or asks LinkedIn to delete the rest |

- **Activating** a campaign or group, or creating a campaign, needs your explicit confirmation that the advertiser is not political.
- **Campaign drafts:** while the ad account itself is still a draft in LinkedIn, for example because it isn't fully set up, Adport creates campaigns as drafts and tells you. In all other accounts they are paused.
- **Group drafts:** LinkedIn creates groups as `ACTIVE` or `DRAFT`, not paused. With the `paused_creation` rule on, Adport turns a requested `ACTIVE` group into a `DRAFT` and tells you.
- **Group budget:** a total budget needs an end date.
- **Dates** are Unix milliseconds, except in `linkedin_set_campaign_schedule`. Adport refuses values in seconds. The preview shows them as readable dates.
- **Group names** can use up to 200 bytes, so accents and emoji count for more than one character.

> [!NOTE]
> Delete from the bottom up: remove ads before their campaign, and campaigns before their group. Canceled ads and campaigns do not have to be removed first. For anything that is not a draft, LinkedIn sets `PENDING_DELETION`. That is a request, not proof that it is gone.

## Change targeting

1. **Find targeting options.** `linkedin_targeting_facets` lists what you can target. `linkedin_targeting_entities` finds the values, such as job titles or places.
2. **Preview the change** with `linkedin_update_targeting`.
3. **Check the audience** in the preview, then approve it. It also shows LinkedIn's notice about discrimination in targeting. If LinkedIn does not answer with the names of the targeting values, nothing is changed. Try again in a few minutes.

> [!WARNING]
> The targeting you supply replaces all included groups of the campaign. Exclusions stay if you leave them out.

- **Locations** are required. Use exactly one location type with modern IDs that start with `urn:li:geo`. To find a location, you must supply a search text in `query`.
- **Audience expansion** only changes when you ask for it.
- **Customer lists and website visitors** can be reached or left out. See [LinkedIn audiences](linkedin-audiences.md#use-an-audience-in-a-campaign).
- **Unsupported settings** in the current targeting make Adport reject the change.

## Save an audience to reuse

A saved audience is a stored targeting definition, not an uploaded contact list. Saving one does not change a campaign. Apply it with the targeting steps above.

| Tool | What it does |
| --- | --- |
| `linkedin_saved_audiences` | Lists saved audiences with LinkedIn's approximate reach |
| `linkedin_get_saved_audience` | Reads one before you edit or delete it |
| `linkedin_create_saved_audience` | Creates one |
| `linkedin_update_saved_audience` | Changes the name, description or targeting |
| `linkedin_delete_saved_audience` | Deletes one for good. It cannot be restored |

A name can have 100 characters, a description 500. An empty description clears the text. New targeting replaces the whole definition.

## Plan bids and budgets

Both tools only read data and create nothing to approve.

| Tool | What it returns |
| --- | --- |
| `linkedin_budget_pricing` | Bid limits, suggested bids and daily budget limits for your targeting, campaign type and bid type |
| `linkedin_supply_forecast` | Estimated results for a future period and budget, with a low and high range |

```prompt
Forecast LinkedIn results for my campaign's targeting next month with a daily budget of 100.
Show the low and high range.
```

### Read a forecast correctly

- **Do not add periods together.** `DAILY`, `SEVEN_DAY`, `THIRTY_DAY` and `CUSTOM` can overlap.
- **Costs per million are not CPC or CPM.** `COST_PER_MILLION_*` is the cost of one million results. `*_PER_MILLION_IMPRESSIONS` is the number of results per million impressions, not a percentage.
- **Daily spend can be higher.** LinkedIn forecasts up to 1.2 times the daily budget, and can show zero after a total budget is expected to run out.
- **An estimate is not an approval.** It does not prove that LinkedIn accepts the campaign, the billing or the ad.
- **A bid below the minimum** can mean poor delivery for Sponsored Updates. For other supported formats, LinkedIn treats the minimum as a limit.

## Technical details

<!-- accordion -->

### Forecast fields

| Field | Rule |
| --- | --- |
| Period | A future start and an end that is not included, both in UTC |
| Budget | Daily, total or both, in millionths of the account's currency |
| `competing_bid` | Required and complete for manual `NONE` and `ENHANCED_CONVERSION` bidding. Leave it out for automatic bidding |
| Target cost and cost cap | Need their own exact amount |
| Connected TV | Needs Sponsored Updates and an explicit choice to include the Audience Network |

A campaign ID you supply must belong to the account. LinkedIn can still reject the period, eligibility or the combination of objective and ad format.

### Planning codes differ from campaign codes

Planning uses its own [objective codes](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ad-budget-pricing-type-combinations?view=li-lms-2026-08), such as `WEBSITE_VISIT`, `WEBSITE_CONVERSION` and `VIDEO_VIEW`. Adport does not translate campaign codes into them.

LinkedIn's documentation uses both `JOB_APPLICATION` and `JOB_APPLICANT`, so Adport sends the value you choose. The code for impressions is `MAX_IMPRESSION`. Ranges such as `urn:li:staffCountRange:(501,1000)` are supported.

### Amounts

You supply budgets and bids in micros: one million is one unit of the account's currency. Adport converts them to exact decimals. Planning results keep LinkedIn's exact amounts, missing amounts stay missing and unknown metrics are marked as having an unknown unit.

`linkedin_set_bid` changes `unitCost`. It rejects campaigns whose bid is managed by a dynamic group budget.

### Targeting search

Without `query`, `linkedin_targeting_entities` browses a list. With it, LinkedIn searches, and you can add `entity_type`, `use_case` and a locale. Results come in pages. If LinkedIn's page data is missing or contradictory, Adport says it does not know whether there is more. Similar-entity search is not covered.

### How saved audience changes are checked

`linkedin_saved_audiences` returns `account_snapshot_hash`. Pass it as `expected_account_hash` when you create. For edits and deletion, pass the audience's own hash as `expected_snapshot_hash`. Creation and edits are read back before Adport reports success.

Your `r_ads` or `rw_ads` permission and your role in LinkedIn decide what you can do. If a result is unclear, Adport returns the ID it knows. Check it before you try again.

### What was tested

- **Campaign creation:** checked live on 2026-12-24. Adport created a text ad campaign as a draft in an ad account that is still a draft, and LinkedIn returned the same objective, bid, budget, location and start date. Paused campaigns in a finished ad account still need a live check.
- **Saved audiences:** checked on 2026-11-04 against LinkedIn's documentation with example data only. Live access and successful changes are not confirmed.
- **Other changes** to campaigns, groups, targeting and bids still need a live check.

### LinkedIn references

[Campaigns](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaigns?view=li-lms-2026-08), [campaign groups](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-campaign-groups?view=li-lms-2026-08), [targeting search](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/ads-targeting?view=li-lms-2026-08), [targeting criteria](https://learn.microsoft.com/en-us/linkedin/shared/references/v2/ads/targeting-criteria), [pagination](https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/pagination), [saved audiences](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/saved-audience-templates?view=li-lms-2026-08), [budget pricing](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ad-budget-pricing?view=li-lms-2026-08) and [supply forecasts](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/ad-supply-forecasts?view=li-lms-2026-08).

<!-- /accordion -->
