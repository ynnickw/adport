# Google Ads keywords

Research keywords, send them to their own landing pages and block searches you do not want to pay for.

## Find keywords

| Tool | What it does |
| --- | --- |
| `google_keyword_ideas` | Suggests keywords from a seed keyword, a page, both, or a whole site |
| `google_keyword_historical_metrics` | Returns past search volume, competition and bid estimates for keywords you supply |

Both only read data. They accept a language and up to ten locations, and use Google Search without partners unless you say otherwise.

```prompt
Suggest keywords for https://example.com/running-shoes in Germany.
Show search volume and the bid range, and leave out brand names.
```

- **These are past estimates**, not forecasts or promises.
- **Google merges close variants**, so you can get fewer rows than keywords.
- **Missing values stay empty.** Adport does not replace them with zero.
- **Bid estimates** use the account's currency. If Adport cannot look it up, the currency is marked as unavailable.

## Set a landing page for a keyword

A keyword can have its own landing page. It replaces the page set in the ad for clicks on that keyword.

`google_add_keywords` sets it when you create a keyword. `google_update_keyword_urls` changes up to 1,000 existing keywords in one call, and the preview shows the old and new address for each. Identify each keyword by `ad_group_id` and `criterion_id`.

| Field | Use |
| --- | --- |
| `final_urls` | The landing page |
| `final_mobile_urls` | A separate page for phones. Needs `final_urls` |
| `tracking_url_template` | A tracking address around the landing page. Needs a final URL on the keyword |
| `final_url_suffix` | Parameters added to the end. Needs a final URL on the keyword |

- **Fields you leave out** stay as they are.
- **To clear a field,** use `[]` for a list of addresses and `null` for the template or suffix.
- **To use the ad's page again,** clear every address option of the keyword in one update.
- **Negative keywords** cannot have a landing page.

## Exclude searches

Use a shared list when several campaigns should ignore the same searches. Use campaign negatives when a list is not worth it.

| Tool | What it does |
| --- | --- |
| `google_negative_keyword_lists` | Shows your lists, their size and the campaigns that use them. Pass `shared_set_id` to read one list with its keywords |
| `google_create_negative_keyword_list` | Creates a list with up to 5,000 keywords and can attach it to up to 100 campaigns |
| `google_update_negative_keyword_list` | Adds or removes keywords in a list |
| `google_link_negative_keyword_list` | Attaches (`action: "attach"`) or detaches (`action: "detach"`) a list. Detaching keeps the list |
| `google_add_campaign_negative_keywords` | Adds the same negatives directly to one or many campaigns |
| `google_add_keywords` with `negative: true` | Adds negatives to one ad group |

> [!WARNING]
> Negative keywords cannot be paused. They affect running campaigns as soon as you approve them.

The preview shows how many keywords each list or campaign gets, with examples of exact, phrase and broad matches. It also shows duplicates and keywords that are already there.

## Technical details

<!-- accordion -->

### Limits

| Limit | Value |
| --- | --- |
| Keywords in one negative list | 5,000 |
| Negative keywords in one campaign | 10,000 |
| Keywords returned when you read a list | 1,000 by default, up to 5,000. `truncated` shows that there are more |

Adport checks Google's first two limits before the dry run. Google itself checks how many lists an account may have and the limits for Performance Max and Shopping campaigns.

### If a large change stops halfway

Changes to shared lists run in batches of up to 1,000. Direct campaign negatives use up to 10,000 operations per request, so the maximum of 20,000 operations takes two requests per phase. A new list is attached to campaigns only after all its keywords are added.

If a later batch fails, earlier ones stay in place and the error lists what was confirmed. Run the same request again: Adport skips what is already there.

### Landing page checks

Addresses must be complete `http` or `https` links without a login in them. Before it changes anything, Adport rejects negative, removed and non-keyword entries. Text, match type, status and bids stay as they are, and Google only receives the fields you supplied.

To check the result, query `ad_group_criterion.keyword.text` and `ad_group_criterion.final_urls` with `google_gaql` and the condition `ad_group_criterion.type = 'KEYWORD'`.

### More results

Keyword ideas come one page at a time. Pass `next_page_token` as `page_token` with the same seed and targeting. A short or empty page can still have a next page.

### Google references

[Keyword planning v25](https://github.com/googleapis/googleapis/blob/master/google/ads/googleads/v25/services/keyword_plan_idea_service.proto), [AdGroupCriterion](https://developers.google.com/google-ads/api/reference/rpc/v25/AdGroupCriterion), [SharedSet](https://developers.google.com/google-ads/api/reference/rpc/v25/SharedSet), [SharedCriterion](https://developers.google.com/google-ads/api/reference/rpc/v25/SharedCriterion), [CampaignSharedSet](https://developers.google.com/google-ads/api/reference/rpc/v25/CampaignSharedSet) and [CampaignCriterion](https://developers.google.com/google-ads/api/reference/rpc/v25/CampaignCriterion).

<!-- /accordion -->
