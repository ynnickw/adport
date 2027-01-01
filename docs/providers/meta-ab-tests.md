# Meta A/B tests

Find out which campaign, ad set or ad works better. Meta shows each person only one version, so the result is not mixed up. [Who can apply a preview?](../approving-changes.md)

## Start a test

1. **Prepare the versions.** Change one thing only, such as the audience or the image. `ad_group_duplicate` and `meta_create_ads` help you make them.
2. **Create the test** with `meta_create_ab_test`. The preview shows the versions, how people are split, and the dates.
3. **Let it run.** A week or two gives a clearer result than a few days.
4. **Read the result** with `meta_list_ab_tests`, and the numbers of each version with `meta_insights`.

```prompt
Compare my two Meta ad sets "Broad" and "Lookalike" in an A/B test for two weeks.
Show me the preview. Do not start it yet.
```

## Choose what to compare

| Compare | Pass | Budget |
| --- | --- | --- |
| 2 to 5 campaigns | `campaign_ids` | The budgets they already have |
| 2 to 5 ad sets | `ad_set_ids` | The budgets they already have |
| 2 to 7 ads of one ad set | `ad_ids` | A part of the budget the ads already have |

- **Split:** people are divided equally. Use `split` to change it, such as `[60, 40]`. Each version needs at least 10%.
- **Dates:** the test starts right away unless you pass `start_time`. It needs an `end_time` at least a day later.
- **Test budget for ads:** pass `daily_test_budget_cents` if the ads have a daily budget, or `lifetime_budget_percentage` if they have a lifetime budget. Nothing is added on top of your budget.

> [!NOTE]
> A test does not turn anything on. If a version is paused, the preview says so. Turn it on, or the test has nothing to measure.

## Change or stop a test

- **Rename it or move the end** with `meta_update_ab_test`.
- **Stop it** with `meta_cancel_ab_test`. The campaigns, ad sets and ads keep running and spending. Pause the ones you no longer want.

A test that has ended or was canceled can no longer be changed. Meta removes a test from the list if you cancel it before it starts.

## Technical details

<!-- accordion -->

### What is checked in advance

Meta has no check for tests in advance, so previews show `serverValidated: false`. Adport checks that everything belongs to the ad account, that the split adds up to 100%, the dates, and that the test budget fits. Meta decides the rest when you approve.

### What has been tested

A test of two paused ad sets was created, listed, renamed, moved and canceled in a live ad account on 23 December 2026. Comparing campaigns and ads, and reading results, are covered by simulated answers only.

### Results

Meta reports a result only for some tests and only once it has enough data. `winner_ids` and `confidence` come from Meta unchanged. If they are missing, compare the versions with `meta_insights`.

### Meta references

[Split testing](https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/split-testing), checked on 23 December 2026.

<!-- /accordion -->
