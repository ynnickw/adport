# Pinterest campaigns and ads

Build a paused Pinterest campaign with ad groups, ads and keywords, then adjust targeting, bids and status one approved step at a time.

## Build a campaign

1. **Create the campaign.** `pinterest_create_campaign` uses Campaign Budget Optimization (CBO), so the budget belongs to the campaign. Budgets are whole micros: `5000000` is 5 units of the account's currency.
2. **Add an ad group.** `pinterest_create_ad_group` asks for the billable event, the bid strategy and the countries or regions to target.
3. **Add an ad.** `pinterest_create_ad` uses an existing eligible Pin. To make a new one, see [Pins and media](pinterest-pins.md).
4. **Review and activate.** New campaigns, ad groups and ads are paused under the default limits. Each one has its own status, and each activation needs its own approval.

```prompt
Create a paused Pinterest campaign with a daily budget of 20 euros and one ad group for Germany.
Use the Pin I name for the ad. Show me each preview.
```

## Find what is there

| Tool | What it does |
| --- | --- |
| `pinterest_list_campaigns` | Lists campaigns, including drafts and archived ones |
| `pinterest_ad_groups` | Lists ad groups and their settings |
| `pinterest_ads` | Shows ads with the text and media of their Pins |
| `pinterest_get_entity` | Reads one campaign, ad group or ad by ID |
| `pinterest_targeting_options` | Lists the targeting choices Pinterest offers |
| `pinterest_audience_estimate` | Estimates the audience size. The estimate is not binding |

Pin previews in `pinterest_ads` need the `boards:read` and `pins:read` permissions. Without them, you still see the ad settings and a warning.

## Change a campaign

| Tool | What it does |
| --- | --- |
| `pinterest_set_campaign_schedule` | Changes the start and end time of a campaign |
| `pinterest_update_ad_group` | Changes name, schedule, targeting and optimization |
| `campaign_rename`, `ad_group_rename` | Renames a campaign or an ad group. Set `provider` to `pinterest` |
| `pinterest_set_ad_group_bidding` | Changes the bid |
| `pinterest_set_ad_group_budget` | Changes an ad group budget when the campaign does not use CBO |
| `pinterest_set_budget` | Changes the amount of a CBO campaign budget. See [Budgets](pinterest-budgets.md) |
| `pinterest_update_ad` | Changes an ad's name, destination and tracking |
| `pinterest_set_campaign_status`, `pinterest_set_ad_group_status`, `pinterest_set_ad_status` | Pauses or activates one level |
| `pinterest_archive_entity` | Archives a campaign, ad group or ad |

- **Targeting:** what you leave out stays. A list you supply replaces the old list.
- **Age:** Pinterest takes age buckets or a minimum and maximum age. The kind you supply replaces the other one. `null` for both `MINIMUM_AGE` and `MAXIMUM_AGE` removes the age limits.
- **Dates:** an end date can be moved but not removed. An ad group with an earlier end date stops first, and the preview names it.
- **Dates with CBO:** Pinterest uses the campaign's dates and can ignore the dates of its ad groups. The preview says so. If Pinterest answers with the old date, Adport does not report the change as applied.
- **Automatic targeting** is off by default and always shown in the preview.
- **Bids:** `MAX_BID` needs a bid. CBO supports `STANDARD` pacing only.
- **Another Pin:** Pinterest only lets you replace `pin_id` on a `DRAFT` ad. For a published ad, create a new paused ad.
- **Ads and Pins are separate.** Editing an ad does not change the original Pin.

## Keywords

| Tool | What it does |
| --- | --- |
| `pinterest_keyword_context` | Selects an account, campaign or ad group and returns its current state |
| `pinterest_keywords`, `pinterest_get_keyword` | Lists keywords by match type, or finds one |
| `pinterest_keyword_metrics` | Shows how often people search for a keyword |
| `pinterest_create_keywords` | Adds up to 100 keywords |
| `pinterest_archive_keywords` | Removes keywords |

| Level | Allowed match types |
| --- | --- |
| Account, campaign | `EXACT_NEGATIVE`, `PHRASE_NEGATIVE`, `BROAD_NEGATIVE` |
| Ad group | The same, plus `BROAD`, `PHRASE` and `EXACT` |

> [!WARNING]
> Archiving a keyword works like deleting it. It disappears from lists and metrics, and Adport cannot promise to bring it back. Removing a negative keyword can make your ads show more widely.

- **No pause:** single keywords cannot be paused. While new items must start paused, you can add positive keywords only if the ad group or campaign is paused. Adport never pauses a running one for you.
- **No keyword bids:** Pinterest has deprecated them. Set the bid on the ad group.
- **Account level:** the list only shows account exclusions, not keywords of campaigns or ad groups.
- **Search frequency** is available for `CA`, `GB`, `US`, `IE`, `AU` and `NZ`. It is a range for the whole country, such as `5M+`, not your campaign's results. Other countries, such as `DE`, are rejected.

## Technical details

<!-- accordion -->

### Limits

| Limit | Value |
| --- | --- |
| Ads per page with Pin previews | 50. Turn off `include_pin_details` for larger pages |
| Pins read at the same time | 4 |
| Keywords per creation | 100 unique pairs of value and match type |
| Keywords searched by `pinterest_get_keyword` | 10,000 visible rows |

Some CBO scheduling features need Pinterest beta access.

### How changes are checked

Adport checks that the parent campaign and conversion tags belong to the selected account. Budget and bid limits also apply to optimization targets such as CPA goals. They limit the configured amount, not what is delivered on a single day.

Keyword changes compare the parent and each keyword with the state you read. `pinterest_archive_keywords` sends `archived: true`.

### If a change only partly succeeds

Adport returns the IDs that Pinterest confirmed. An incomplete or mismatched receipt is not reported as success. Check those IDs before you try again, and never repeat an unclear creation or archive.

### List filters

Pinterest's live endpoint kept only the last value of repeated status filters, which hid archived items. Adport sends filters as comma-separated values.

### Verification

Live tests covered reading settings, targeting and estimates, creating a paused CBO campaign and ad group, and changing name, locale, bid and budget. Pinterest rejected an ad group budget under CBO, as expected. The test items were then archived and confirmed.

Creating an ad from a real Pin and reading its media need an eligible Pin and the right permissions. Contract tests do not prove those permissions. The keyword search frequency limits come from a live check.

<!-- /accordion -->
