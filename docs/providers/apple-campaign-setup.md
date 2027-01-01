# Apple Ads campaigns and keywords

Create Apple Ads campaigns, choose keywords, show custom product pages and research search terms. [Who can apply a preview?](../approving-changes.md)

## Create a campaign

1. **Find your app** with `apple_search_apps`. Check with `apple_app_eligibility` that Apple allows ads for it.
2. **Create the campaign** with `apple_create_campaign`. Choose the countries, daily budget and placement, and start and end dates if you want them.
3. **Create an ad group** with `apple_create_ad_group`. It needs a bid and a start time in UTC.
4. **Add keywords** with `apple_create_keywords`, for ads in search results.
5. **Enable it** when you are ready. Campaign, ad group, keyword and ad each have their own status.

> [!NOTE]
> Apple cannot test a change in advance. The preview is made by Adport, and Apple can still reject the change when you [approve it](../approving-changes.md).

### Placements

You choose one of these places in the App Store: search results, the Search tab, the Today tab or product pages. If you do not choose, the campaign uses search results. Not every account or app can use every placement.

## Change campaigns and ad groups

| Tool | What it does |
| --- | --- |
| `apple_campaigns`, `apple_adgroups` | Show campaigns, and ad groups with bids, devices, Search Match and status |
| `apple_set_budget`, `apple_set_bid` | Change the daily budget of a campaign, or a bid |
| `apple_set_campaign_status`, `apple_set_ad_group_status` | Enable or pause |
| `apple_set_campaign_schedule`, `apple_set_ad_group_schedule` | Change start or end dates in UTC, or remove the end date, without changing the status |
| `campaign_rename`, `ad_group_rename` | Rename a campaign or an ad group. Set `provider` to `apple` |
| `apple_update_targeting` | Changes the countries and placement of a campaign, or the audience, devices, locations and schedule of an ad group |
| `apple_delete_resource` | Deletes a campaign, ad group, keyword, ad or other item permanently |

`apple_update_targeting` replaces the whole list for each setting you supply. Settings you leave out stay as they are.

### Extend a campaign that has ended

An ad group can have its own end date. If it does, a longer campaign does not restart it. Change both with `apple_set_campaign_schedule` and `apple_set_ad_group_schedule`. The preview for the campaign names the ad groups that end earlier. An ad group without an end date follows its campaign. Do this before the campaign ends. Apple does not allow changing the end date of a campaign that has already ended, so you need a new campaign then.

## Keywords

| Tool | What it does |
| --- | --- |
| `apple_keywords` | Shows keywords with match type, bid and status |
| `apple_create_keywords` | Adds up to 100 keywords at once, paused by default |
| `apple_set_keyword_status` | Enables or pauses a keyword |
| `apple_negative_keywords` | Shows excluded searches of an ad group or a whole campaign |
| `apple_create_negative_keywords` | Excludes searches for one campaign or one ad group |
| `apple_set_search_match` | Turns Search Match on or off. You cannot turn it off where Apple requires it |

- **Bids:** leave out both the bid and the currency to use the bid of the ad group.
- **Negative keywords** work as soon as you approve them. They are never paused.

## Ads and product pages

An ad shows your App Store page. To show a different version, use a custom product page from App Store Connect:

1. **Find the page** with `apple_product_pages`.
2. **Create a creative** for it with `apple_create_creative`, using your app's `adam_id` and the `product_page_id`.
3. **Wait until it is `VALID`.** Check with `apple_creatives`.
4. **Create the ad** with `apple_create_ad`. It starts paused.

| Tool | What it does |
| --- | --- |
| `apple_ads`, `apple_creatives` | Show ads and creatives with type, destination and status |
| `apple_update_ad`, `apple_update_creative` | Rename them |
| `apple_set_ad_status` | Enables or pauses an ad |

- **Images and text** come from App Store Connect. You cannot edit your store page here.
- **The default product page** has one creative per app and account. Use the existing one. It cannot be deleted.
- **An ad keeps its creative.** To use another one, create a new ad.

> [!IMPORTANT]
> In a live test, Apple rejected new ads in a Search Results campaign, although its guide describes this. Ads in a Search tab campaign worked. Apple also refused to delete single ads for the default product page. Pause them or remove the ad group.

## Reports and research

| Tool | What it does |
| --- | --- |
| `apple_report` | Reports by campaign, ad group, ad, keyword or search term. All except campaigns need a `campaign_id` |
| `apple_impression_share` | Your share of impressions and your rank |
| `apple_search_term_popularity` | How popular search terms are, by week or month |
| `apple_suggestions` | Suggests keywords, phrases, categories or a target CPA |
| `apple_search_suggestions` | Looks up the popularity of phrases and categories |
| `apple_recommendations` | Apple's budget and target CPA ideas for an app or brand. Reading them changes nothing |
| `apple_apply_recommendations`, `apple_dismiss_recommendations` | Preview applying or dismissing those ideas |
| `apple_change_history` | Shows who changed what. Needs the entity types and a time range in UTC |
| `apple_search_geo`, `apple_supported_languages` | Look up locations, languages and locales. States, cities and postal codes need a `country_code` |

Some combinations are not possible:

| Report | Limits |
| --- | --- |
| Search terms | Account time only (`ORTZ`), no hourly data, no empty rows |
| Ads | No hourly data. Breakdown by country only |
| Keywords and search terms | Breakdown by device and country |

## Ads in Apple Maps

> [!NOTE]
> These tools have not been tested with a live Maps account. They were tested against Apple's documentation only. Apple must give your account access to Business Brands. App Store access is not enough.

| Tool | What it does |
| --- | --- |
| `apple_business_brands`, `apple_locations`, `apple_location_groups`, `apple_assets` | Show your brands, places, location groups and images |
| `apple_upload_asset` | Uploads a PNG, JPEG or HEIC image for a brand |
| `apple_create_location_group`, `apple_update_location_group` | Create or change a group of places, as a fixed list or by rules |
| `apple_create_brand_campaign` | Creates a Maps campaign with `MAX_ENGAGEMENTS`, `MANUAL_CPT` or `MANUAL_CPM` |
| `apple_create_brand_ad_group` | Creates an ad group for your locations. It takes over pricing and bidding from the campaign |
| `apple_create_brand_creative` | Combines your brand images with text in each language. It opens the place card in Maps |
| `apple_update_brand_creative_copy` | Changes the text of one language |

After that, link the creative with `apple_create_ad`. A change to a creative can affect every ad that uses it, and Apple reviews it.

## Technical details

<!-- accordion -->

### Fields and formats

- **Times** use UTC in the form `YYYY-MM-DDTHH:mm:ss.SSS`, with an optional `Z`. `start_time` is required for an ad group.
- **Ad groups** can be filtered by `campaignId`. Pass `resource_id` for a single record.
- **Keywords** need a `campaignId` or `adGroupId` filter. Negative keywords always need an `adGroupId` filter.
- **Negative keywords of a campaign:** filter by `campaignId` and add `adGroupId` with `IS_NULL` for the ones set on the campaign itself, or with `IS_NOT_NULL` for the ones in its ad groups. Leave out the value for both.
- **Filters:** `apple_adgroups`, `apple_keywords`, `apple_negative_keywords` and `apple_product_pages` accept `EQUALS` with a list that holds one value. Newer tools accept Apple's other operators and single values.
- **Long lists** use `offset` and `limit`.
- **The app or Maps setting** of a campaign (supply source) cannot be changed.
- **Location groups** keep their type, fixed or by rules. An ad group accepts up to 25 groups, all of the same brand and `VALID`. A group by rules can have up to 25 rules. You can change or delete a group only while it is `VALID`.
- **Shared budgets** can be read with `apple_shared_budgets` and changed with `apple_set_shared_budget`. Apple keeps them for the whole organization, so changing one needs a role for the organization and not only for one ad account. If the budget covers more ad accounts, the preview names them, and all of them must be open to changes in Adport.

### If a batch fails

Batches use `allowPartialSuccess: false`, so all items should succeed or fail together. If Apple still reports an error for one item, Adport shows it. Read the list again before you repeat the request, so that you do not create duplicates.

### Apple endpoints

| Tool | Endpoint |
| --- | --- |
| `apple_search_apps` | `GET search/apps`, or `GET apps/{adamId}` for each of the `adam_ids` |
| `apple_search_geo` | `GET search/geo` |
| `apple_app_eligibility` | `POST eligibilities/apps/query`, with a numeric Adam ID |
| `apple_supported_languages` | `POST metadata/apps/supported-languages/query` |
| `apple_report` | `POST reports/apps/{entity}/query` |
| `apple_recommendations` | `POST recommendations/{category}/query` |
| `apple_suggestions` | `POST suggestions/{category}/query`. Phrases and categories use `queryType: SUGGESTION` |
| `apple_search_suggestions` | The same, with `queryType: SEARCH` |
| `apple_impression_share` | `POST insights/apps/impression-share/query`, in UTC. The filter for the promoted app uses `IN` |
| `apple_search_term_popularity` | `POST insights/apps/search-term-popularity/query` |
| `apple_change_history` | `POST change-history/query` |

The cross-platform `report` tool reads accounts, campaigns, ad groups and ads. It looks up the campaigns first and reads Apple Maps campaigns from `POST reports/business-brands/{entity}/query`. Days follow the account's reporting time zone (`ORTZ`).

### Creatives

For product pages, `creativeSpec` is empty, because Apple takes everything from App Store Connect. Some creatives have a destination but no preview image. For Business Brands, `apple_update_creative` can replace the complete content. Changing the text of one language keeps the images, the format and the other languages.

### What was tested

Live checks on 2026-11-03 covered reading, creating paused campaigns, ad groups and keywords, targeting, Search Match, renaming creatives, keyword bids and status, and creating Search tab ads, renaming them and changing their status. Maps changes were only tested at request level, because the test account has no Business Brand access.

The formats were compared with Apple's documentation on 2026-10-24, and reports and research with Apple's SDK and an existing account on 2026-11-03. They apply to v1. The older v5 API retires on 2027-01-26.

### Apple references

- **Changes:** [keywords](https://developer.apple.com/documentation/apple-ads-platform-api/post-keywords-bulk-create), [negative keywords](https://developer.apple.com/documentation/apple-ads-platform-api/negativekeywordcreate), [campaigns](https://developer.apple.com/documentation/apple-ads-platform-api/campaignupdate), [creatives](https://developer.apple.com/documentation/apple-ads-platform-api/creativecreate), [accounts](https://developer.apple.com/documentation/apple-ads-platform-api/adaccount) and [Maps ads](https://developer.apple.com/documentation/apple-ads-platform-api/journey-apple-maps-brand-ads).
- **Reports and research:** [reports](https://developer.apple.com/documentation/apple-ads-platform-api/apps-reports-endpoints), [suggestions](https://developer.apple.com/documentation/apple-ads-platform-api/suggestions-endpoints), [insights](https://developer.apple.com/documentation/apple-ads-platform-api/insights-endpoints) and the [Node SDK](https://github.com/apple/apple-ads-platform-api-node/tree/e81717d119c565048f3689416f453c2465a905ec).

<!-- /accordion -->
