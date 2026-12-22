# LinkedIn Ads demographic reports

See which industries, job titles, companies and countries your LinkedIn ads reach, and what each group costs.

## Run a report

```prompt
Show LinkedIn impressions, clicks and spend by industry for October.
Mention which data LinkedIn leaves out.
```

`linkedin_demographic_report` groups results by one of these:

| People | Companies | Places |
| --- | --- | --- |
| Seniority | Company | Country |
| Job title | Company size | Region |
| Job function | Industry | |

Choose the metrics and a period: `ALL`, `DAILY`, `MONTHLY` or `YEARLY`. You can limit the report to certain campaigns. Dates are UTC, and the start and end date are both included.

## Read the numbers correctly

> [!IMPORTANT]
> These reports are never complete. Do not add up the groups to get a total for the account. Use a normal campaign report for that.

- **Numbers are approximate.** LinkedIn hides groups with fewer than three events.
- **Only the top groups count.** LinkedIn keeps the 100 largest values per ad and day.
- **Data arrives late,** by 12 to 24 hours.
- **A missing group is not zero.** Missing metrics stay empty.
- **An empty report** can mean no activity or no permission to read the data.
- **Amounts** are in the account's currency.

You cannot use conversion value, unique reach or carousel metrics in these reports.

## Technical details

<!-- accordion -->

### Example request

```json
{
  "account_id": "YOUR_ACCOUNT_ID",
  "pivot": "MEMBER_INDUSTRY",
  "date_range": { "start": "2026-10-01", "end": "2026-10-31" },
  "metrics": ["impressions", "clicks", "costInLocalCurrency"],
  "resolve_names": true,
  "limit": 100
}
```

### Large reports

LinkedIn returns at most 15,000 rows and has no next page. Your own `limit` is reported separately. If the report is cut off, choose a shorter period or fewer campaigns. `complete` stays `false` even when `truncated` is `false`, because LinkedIn always leaves some groups out.

### Months and years

LinkedIn can widen a period to full months or years. Adport then rejects the result and does not relabel it. Ask again with the full month or year as the dates.

### Names

LinkedIn returns IDs. With `resolve_names`, Adport looks up the names of the first 100. If the lookup fails, you still get the report with the IDs.

`linkedin_resolve_targeting_entities` looks up to 100 IDs directly, in a locale you choose, and lists the ones it could not find. One ID can belong to several targeting types: Germany appears under `locations`, `profileLocations`, `ipLocations` and `contextualCountries`. If names conflict, the ID is listed in `ambiguous_urns` and the report shows no name for it.

### What was tested

The name lookup for Germany was checked with a live account. The reports follow Marketing API version `202608`. LinkedIn's newer DMA grouping is not available.

### LinkedIn references

[Reporting](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ads-reporting?view=li-lms-2026-08), [metrics and groupings](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/ads-reporting-schema?view=li-lms-2026-08) and [targeting IDs](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/ads-targeting?view=li-lms-2026-08).

<!-- /accordion -->
