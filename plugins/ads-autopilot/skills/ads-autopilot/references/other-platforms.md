# Other platforms

The method in [diagnose.md](diagnose.md) works everywhere. These notes cover what is different. Platform rules change, so check the platform's help page before you rely on a limit.

## Microsoft Advertising

- Imported Google campaigns often keep Google's budgets and bids. Check both after every import.
- Look at the split between owned sites (Bing, Yahoo) and search partners before you judge a campaign. DuckDuckGo ads are bought here too.
- Search terms come from `microsoft_search_term_report`. `scripts/search_terms.py` reads that export as well.
- Conversions need a working UET tag: `microsoft_linked_uet_tags`, `microsoft_conversion_goals`.

## LinkedIn

- Clicks cost more, so accounts have less data. Use longer periods, often 60 to 90 days.
- Judge campaigns on qualified leads or pipeline, not on cost for each lead.
- Check who saw the ads with `linkedin_demographic_report` (job, company, industry). Then exclude what does not fit.
- Turn off audience expansion and the Audience Network if you need tight targeting. Compare results before and after.

## TikTok

- Creative wears out faster than on other platforms. Compare each ad with its own first days.
- Ad groups need steady results to learn. Avoid several edits in one day.
- Check the attribution window. View-through conversions can make up a large share.

## ChatGPT (OpenAI Ads)

- New, and still changing. Read OpenAI's help before you state a limit or a price.
- Context hints describe the need, they are not keywords and do not guarantee delivery.
- Spend and conversions arrive late. Do not judge the last two days.
- Reports use a 30-day click and 1-day view window by default in Adport.
- Adport can report, create paused campaigns, change budgets, and pause or start campaigns, ad groups and ads. New ad groups and ads need OpenAI's Ads Manager.

## Reddit, Pinterest, Snapchat, X, Spotify

- Compare them on new customers, not on clicks. Click quality differs a lot.
- Reddit: check community and keyword targeting separately.
- Pinterest: people plan early, so conversions take longer. Use a longer lag.
- Snapchat: look at view-through and swipe-up results separately.
- Spotify: mostly reach. Do not hold it to a last-click CPA.

## Apple Ads

- The unit is an install, then what the user does in the app. Installs alone do not show value.
- Keep brand, category, competitor and discovery campaigns apart.
- Move good search terms from discovery to exact match, and exclude them in discovery.

## Amazon, eBay and other marketplaces

- Use total sales as well as ad sales. Ads can replace sales that would have happened.
- Judge spend against the margin of each product.

## Comparing platforms

Each platform credits itself. Put them side by side, with the window next to each number. For a total, use the shop, the CRM or analytics. Move budget between platforms in small steps, and check total sales, not the platform's own ROAS.
