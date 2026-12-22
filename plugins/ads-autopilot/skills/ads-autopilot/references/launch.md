# Plan and launch

## Brief

Write this down before you build anything:

- **Offer and page.** Open the page. Does it say what the ad will say?
- **One conversion** as the goal, tested end to end with a real test event.
- **What you can pay** for it (`ads_math.py breakeven`).
- **Audience and place**, languages, and who to exclude.
- **Budget and end date.** Enough to learn something: clicks needed x expected CPC.
- **When to stop.** Agree on the number now, not when the results are in.

If the budget cannot buy the clicks from `ads_math.py zero` for the expected conversion rate, say so. Suggest a narrower test or an earlier step in the funnel as the goal.

## Choose the channel

| Situation | Start with |
| --- | --- |
| People already search for it | Google or Microsoft Search, exact and phrase match |
| People do not know it exists | Meta, TikTok, Reddit |
| A specific job title or company | LinkedIn |
| Physical products with a good feed | Shopping, then Performance Max |
| An iOS app | Apple Ads |

One channel done properly beats four small tests.

## Structure

- Split campaigns only where budget, goal, country or language differ.
- Keep brand searches in their own campaign, so they do not hide the rest.
- Group ads by intent: one need, one promise, one page.
- Use names you can filter: `platform_country_goal_audience_offer`. Put dates in labels, not in names.

## Tracking

| Platform | Click ID | Campaign parameters |
| --- | --- | --- |
| Google | `gclid` (auto-tagging) | Final URL suffix: `utm_source=google&utm_medium=cpc&utm_id={campaignid}&utm_content={creative}` |
| Microsoft | `msclkid` (auto-tagging) | Final URL suffix: `utm_source=bing&utm_medium=cpc&utm_id={CampaignId}&utm_content={AdId}` |
| Meta | `fbclid` | URL parameters field, see [meta-ads.md](meta-ads.md) |
| LinkedIn | `li_fat_id` | Campaign Manager's URL tracking parameters |
| TikTok | `ttclid` | URL parameters at ad level |

Click one ad preview and read the final address. Redirects and consent tools often drop parameters.

## Ad copy

1. Collect real words first: reviews, search terms, sales calls, competitor ads.
2. Write three different ideas, not three versions of one: the problem, the result, the proof.
3. Only claim what the page proves. No invented numbers, reviews or deadlines.
4. Count characters. Google responsive search ads: headlines 30, descriptions 90. ChatGPT ads: headline 50, description 100.

## Before you start spending

- [ ] Everything was created paused
- [ ] Right account, currency, time zone and billing
- [ ] Daily budget x 30 fits the plan
- [ ] Location setting is people **in** the place, if that matters
- [ ] Search campaigns do not run on Display by accident
- [ ] Conversion fired once, with the right value
- [ ] Pages load on a phone, and forms work
- [ ] Links carry the parameters
- [ ] Special ad categories are declared (housing, jobs, credit, politics)
- [ ] First check and stop rule are in the calendar

Starting a campaign is always its own approval, separate from creating it.

## Tests

- Change one thing. Use the platform's experiment tool so that people are split properly.
- Get the size from `ads_math.py sample`. A 3% rate and a 20% lift need about 13,900 clicks for each version. If that is out of reach, test a bigger difference.
- Set the length before the start: at least two full weeks. Do not stop early because it looks good.
- Write down the result, including when nothing changed. Then the idea does not come back in three months.

## The first two weeks

| When | Check |
| --- | --- |
| Day 1 | Ads approved, spend started, conversions arriving, links correct |
| Day 3 | Search terms or placements that are clearly wrong |
| Day 7 | Delivery and click rate. No CPA verdict yet |
| Day 14 | First decision against the stop rule |
