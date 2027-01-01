# Review your advertising week

Use **Results → Overview** to compare campaign performance. The default shows the last seven complete days against the seven before them.

## Compare performance

1. Choose a date range. The numbers load first. Each percentage compares the selected range with the same number of days immediately before it. Today can still be incomplete.
2. Choose a currency if your projects use more than one. Adport does not convert currencies. Partial reports keep their available results and omit the comparison.
3. Check **What changed** for up to three campaigns with at least 5% of spend in that currency. A campaign appears when spend or cost per conversion moves by at least 15%, or tracked conversions fall to zero. Paused campaigns are excluded. If no campaigns qualify, the section stays hidden.

Use **Settings → Projects → Compare projects** for weekly totals by project and currency. Use **Changes → Approvals** for pending requests.

To get this comparison by email, add a [scheduled report](alerts-and-reports.md#scheduled-reports).

### Compare two accounts

> Compare spend and tracked conversions for the last two complete weeks, by account and currency. Flag missing data and keep the totals separate.

For example, an account goes from €100 and five conversions to €150 and five. The cost per conversion rises from €20 to €30. A second account spends $90 but has no conversion data. Leave its cost per conversion unknown. Check tracking before proposing a cut.

## Look at the evidence first

Start with campaigns that have spend and no conversions. Before you change one, check:

- **Tracking:** does the conversion still arrive on the platform?
- **Delay:** are recent conversions still missing?
- **Attribution:** which clicks and views does the platform count?

A missing metric shows as N/A. If a platform failed or the report was cut off, fix that in the campaign report before you compare periods.

## Review a finding

Editors can run an audit of the last 30 days from **Findings**. An audit saves findings and never changes an ad.

| Action | What it does |
| --- | --- |
| **Details** | Shows the evidence and the recommendation |
| **Preview pause** | Previews pausing the campaign, if the finding suggests it. Check the account, then hold to apply |
| **Dismiss** | Skips this finding in future audits |

A new audit can update open findings. Older findings can stay visible even if a later audit no longer raises them, so check the date.

> [!NOTE]
> If a result is unconfirmed, check the ad platform and the history before you try again.

## Check results after a change

Open **History → Compare results** on a change. Adport compares the seven complete days before it with the seven after. The day of the change is left out, in UTC.

- **Campaign:** for a Google Ads budget edit, check the displayed name and ID. Adport uses the campaign only if it recorded an exclusive budget and can match the ID and currency in both weeks.
- **Whole account:** older edits, shared budgets and ambiguous matches show account totals instead. A missing campaign can mean it had no reportable activity. Incomplete reports do not show a comparison.
- **Dates:** the platform's own time zone can differ from UTC.
- **Other causes:** season, other edits and late conversions also affect the comparison.

### Write a client update

For a change on 10 June, check 3–9 June against 11–17 June on or after 18 June UTC. Open **Dates and previous results** and confirm the scope above the numbers. Check History for other edits in both weeks.

> Summarize the scope, dates, spend and tracked conversions. List other edits and possible reporting delays. Leave the cause open.

Example with sample data

> “Brand Search (campaign 77) spent €280 before the edit and €245 afterward, down 12.5%. Both weeks recorded 14 conversions. We also changed the ads on 13 June. Check late conversions before adjusting the budget again.”

If the label says **Whole account**, report the account totals and omit any claim about an individual campaign.

## Next steps

<!-- cards -->
- [Approve changes](../approving-changes.md): See what is checked before an ad changes.
- [Report metrics](../reporting-semantics.md): Compare currencies, dates and conversions correctly.
<!-- /cards -->
