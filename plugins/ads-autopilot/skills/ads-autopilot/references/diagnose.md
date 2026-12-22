# Diagnose an account

## Compare like with like

Pull the same metrics for two equal periods with the same weekdays, plus six to eight earlier periods. The earlier periods show what is normal for this account.

- End the range before the conversion lag. With a lag of 3 days, stop 3 days ago.
- Split the range where someone changed budgets, bids, tracking or offers. An average across such a change describes neither side.
- Read the account's change history first. Most sudden moves start there.
- With fewer earlier periods, continue, and say that you cannot tell what is normal here.
- If the data ends more than two weeks ago, say so first. The account may already be different.

Then break the total down by campaign **before** you explain it. Often one campaign moved and the rest held steady. If every campaign kept its CPA but the total rose, spend moved to the expensive ones, and the fix is allocation.

## Follow the chain

Do this for each campaign that moved. Go from top to bottom and stop only when the links you found explain the size of the move. Two can be true at once. Higher spend alone does not explain a higher CPA.

| # | Check | If it moved, look at |
| --- | --- | --- |
| 1 | **Tracking:** do conversions match the shop, CRM or analytics? | Removed tag, double counting, consent banner, failed import |
| 2 | **Delivery:** did spend or impressions change? | Budget cap, billing, disapproved ads, learning phase |
| 3 | **Traffic price:** CPM and CPC | Auction pressure, season, wider targeting, new placements |
| 4 | **Response:** click rate | Worn-out creative, wrong audience, new competitor offer |
| 5 | **Conversion rate** | Landing page, price, stock, form, traffic mix |
| 6 | **Value:** order value or lead quality | Product mix, discounts, junk leads |

Two formulas locate the cause quickly:

- CPA = CPC / conversion rate
- ROAS = conversion rate x order value / CPC

Put the old value of one part into the formula to see how much of the move it explains.

## Is it real or chance?

- **One week against one week is not a trend.** Hold unless the value is outside the range of the last six to eight periods, or has moved the same way three times in a row. Broken tracking, broken pages and spend over the cap do not need this test.
- **Does an item cost too much?** Run `ads_math.py cost` with its spend, conversions and break-even CPA. It also works with no conversions, and it is the best test before a cut.
- **No conversions yet?** Run `ads_math.py zero` with the clicks and the expected conversion rate. With a 3% rate, it takes 99 clicks before zero conversions means much. Use the rate of similar traffic. Brand campaigns convert far better, so leave them out.
- **Comparing two ads or pages?** Run `ads_math.py compare`. With fewer than five conversions on a side, there is nothing to compare.
- **What can you afford?** Run `ads_math.py breakeven`. For leads, the margin of one lead is the break-even CPA. Judge spend against break-even, not against an average from the internet.

## Where the money goes

Look for these first, in this order:

1. Spend on items with no conversions, after the chance test above.
2. Spend at a cost worse than break-even.
3. Good campaigns that stop early because of their budget.
4. Money shown as performance that would have come anyway, such as brand searches and retargeting of recent buyers. Label it. Do not cut it without a test.

Give each finding in money for the period you measured. Do not project yearly savings.

## Decide

| Decision | When |
| --- | --- |
| **Investigate** | The data cannot be trusted. This beats every other decision |
| **Fix** | A known problem with a known fix: broken page, wrong setting, disapproved ad |
| **Test** | A likely cause that needs proof. Name the metric, the length and the stop rule |
| **Hold** | Normal variation, too little data, or a recent change that needs time. Say what would change your mind |

Choose a check date with enough complete days, and avoid holidays that distort the numbers. Hold is a good answer. An account that changes every day never learns.

## Audit

For a full audit, go through the platform file and mark each check **Pass**, **Fail**, **Unknown** or **Not applicable**.

- Report two numbers: checks passed out of those you could verify, and how much you could verify at all.
- Unknown is not a fail. "I could not see your pixel" is not "your pixel is broken".
- If you could verify less than 60% of the checks, give the findings without a score.
- A platform you could not read is missing from the audit. Say so.

## Report

For someone who did not ask for the details:

1. Result against the goal, one line for each account and currency.
2. What changed and why, at most three points, with how sure you are.
3. What was done, and what it did.
4. What needs a decision from the reader.

Leave out every metric that does not support one of these.
