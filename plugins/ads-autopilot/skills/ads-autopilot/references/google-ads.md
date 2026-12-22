# Google Ads

Work through the sections in order. Each query is GAQL. Without a connector, ask for the matching Google Ads report as CSV.

With Adport, use `google_gaql`. It takes the parts of the query instead of one string: `customer_id`, `resource` (after `FROM`), `fields` (a list), `conditions` (one entry for each `AND`), `order_by` and `limit`.

Costs come back in micros: divide `cost_micros` and `amount_micros` by 1,000,000.

## 1. Can the data be trusted?

```sql
SELECT customer.auto_tagging_enabled, customer.time_zone, customer.currency_code, customer.conversion_tracking_setting.conversion_tracking_status FROM customer LIMIT 1
```

```sql
SELECT conversion_action.name, conversion_action.type, conversion_action.status, conversion_action.primary_for_goal, conversion_action.counting_type, conversion_action.click_through_lookback_window_days, conversion_action.value_settings.default_value FROM conversion_action WHERE conversion_action.status = 'ENABLED'
```

```sql
SELECT campaign.name, segments.conversion_action_name, metrics.conversions, metrics.all_conversions FROM campaign WHERE segments.date DURING LAST_30_DAYS AND metrics.all_conversions > 0
```

Look for:

- **A soft action counted as a goal.** Page views, scrolls or clicks marked primary teach bidding to buy page views.
- **Double counting.** The same purchase from the Google tag and an imported GA4 event, both primary.
- **Wrong counting type.** Leads usually count once per click. Purchases count every time.
- **Values that are all the same** on a shop, which makes ROAS meaningless.
- **Zero conversions in every campaign.** Suspect tracking before you suspect the campaigns.

If any of these holds, the decision is **Investigate**. Skip bidding and budget advice until it is fixed.

## 2. Where is the limit: budget, rank or demand?

```sql
SELECT campaign.id, campaign.name, campaign.advertising_channel_type, campaign.primary_status, campaign.primary_status_reasons, campaign.bidding_strategy_type, campaign_budget.amount_micros, campaign_budget.explicitly_shared, metrics.cost_micros, metrics.clicks, metrics.conversions, metrics.conversions_value, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share FROM campaign WHERE segments.date DURING LAST_30_DAYS AND campaign.status = 'ENABLED' ORDER BY metrics.cost_micros DESC
```

| Lost to budget | Lost to rank | Reading | Usual next step |
| --- | --- | --- | --- |
| High | Low | Budget-limited | Raise the budget only if CPA or ROAS is on target and search terms are clean |
| Low | High | Rank-limited | Improve ad relevance, landing page or bid. More budget will not be spent |
| High | High | Both | Narrow the campaign first, then fund what remains |
| Low | Low | Demand-limited | New keywords, audiences or channels. Budget changes do nothing |

A shared budget changes every campaign that uses it. Name them all before you propose a change.

## 3. What was bought?

```sql
SELECT search_term_view.search_term, search_term_view.status, campaign.id, campaign.name, ad_group.id, segments.keyword.info.text, segments.keyword.info.match_type, metrics.clicks, metrics.cost_micros, metrics.conversions FROM search_term_view WHERE segments.date DURING LAST_30_DAYS ORDER BY metrics.cost_micros DESC LIMIT 1000
```

- Google hides rare searches. Give the campaign's own totals to the script with `--totals` to see how much clicks, cost and conversions the report leaves out. The hidden part can be the larger problem.
- Save the rows as CSV and run `scripts/search_terms.py` for each campaign (`--campaign`) to find words that waste money across many searches. One search rarely has enough clicks to judge.
- Sort candidates into: **exclude** (clearly the wrong intent), **add as keyword** (converts, not yet a keyword), **move** (served by the wrong ad group), **fix the page** (right intent, no conversions).
- Before you exclude a word, check it against active keywords and against searches that converted. Negatives do not match close variants the way keywords do, so plurals and misspellings need their own entry.
- Name the match type for each negative. Phrase is a good start for a word with the wrong intent, exact for one bad search. Broad blocks every search that has all the words in any order.
- Never suggest negatives without this report.

## 4. Keywords and ads

```sql
SELECT ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.quality_info.quality_score, ad_group_criterion.quality_info.creative_quality_score, ad_group_criterion.quality_info.post_click_quality_score, ad_group_criterion.quality_info.search_predicted_ctr, metrics.clicks, metrics.cost_micros, metrics.conversions FROM keyword_view WHERE segments.date DURING LAST_30_DAYS AND ad_group_criterion.negative = FALSE ORDER BY metrics.cost_micros DESC LIMIT 200
```

```sql
SELECT campaign.name, ad_group.name, ad_group_ad.ad.id, ad_group_ad.ad_strength, ad_group_ad.policy_summary.approval_status, ad_group_ad.ad.final_urls FROM ad_group_ad WHERE ad_group_ad.status = 'ENABLED'
```

- Weight quality score by spend. A score of 3 on a keyword without spend is not a finding.
- Use the three components to choose the fix: ad relevance (copy), landing page experience (page), expected CTR (offer and headline).
- Ad strength measures variety, not results. Do not rewrite a winning ad to raise it.
- Open the final URLs. A broken or redirected page explains more than any bid.

## 5. Settings that leak money

```sql
SELECT campaign.name, campaign.geo_target_type_setting.positive_geo_target_type, campaign.network_settings.target_search_network, campaign.network_settings.target_content_network, campaign.tracking_url_template, campaign.final_url_suffix FROM campaign WHERE campaign.status = 'ENABLED'
```

```sql
SELECT campaign.name, segments.ad_network_type, segments.device, metrics.cost_micros, metrics.clicks, metrics.conversions FROM campaign WHERE segments.date DURING LAST_30_DAYS ORDER BY metrics.cost_micros DESC
```

- `PRESENCE_OR_INTEREST` also shows ads to people interested in a place, not only in it. Local businesses usually want `PRESENCE`.
- Search campaigns with the Display Network on often spend there without results. Check the split before you say so.
- Compare search partners with Google search on the same campaign.

## 6. What changed?

```sql
SELECT change_event.change_date_time, change_event.client_type, change_event.change_resource_type, change_event.changed_fields, campaign.name FROM change_event WHERE change_event.change_date_time DURING LAST_14_DAYS ORDER BY change_event.change_date_time DESC LIMIT 200
```

The API keeps this detail for 30 days. For older changes, ask the user for the Change history page in Google Ads. Changes made in Google Ads Editor may be missing, so an empty list does not prove that nobody touched the account.

## Performance Max

- Judge it on new customers and total results, not on its own ROAS. It often takes credit for brand searches.
- Check brand exclusions, final URL expansion and asset groups without assets. Adport: `google_performance_max_context`, `google_asset_groups`.
- Compare total account conversions before and after, not only the campaign.

## Changing things

| Goal | Adport tool | Watch out for |
| --- | --- | --- |
| Budget | `google_set_budget` | Shared budgets. Keep steps at 20% or less |
| Pause or start a campaign | `google_set_campaign_status` | Starting a campaign starts spending |
| Pause an ad group, ad or keyword | `google_set_ad_group_status`, `google_set_ad_status`, `google_set_keyword_status` | Keep one serving ad in every active ad group |
| Exclude searches | `google_add_campaign_negative_keywords`, `google_create_negative_keyword_list` | Overlap with active keywords |
| Bidding | `google_set_bidding_strategy`, `google_set_bid_ceiling` | A change restarts learning. Do not combine it with a budget change |
| New ads | `google_create_responsive_search_ad` | 3 to 15 headlines of up to 30 characters, 2 to 4 descriptions of up to 90 |
| Test properly | `google_create_experiment` | Fix the metric, length and stop rule before it starts |

Do not judge a campaign while `primary_status` is `LEARNING`, or in the first two weeks after a bidding change.
