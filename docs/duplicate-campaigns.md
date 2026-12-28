# Copy campaigns, ad groups and ads

Copy what already works, then change one thing in the copy. This works the same way on every ad platform, and the copy always starts paused.

## Make a copy

1. **Ask for the copy.** Name the campaign and give the copy a name.
2. **Check the preview.** It shows the budgets and bids, how many ad groups and ads are copied, and what the platform does not let Adport take over.
3. **Approve it.** Adport creates the copy from top to bottom.
4. **Change the copy**, for example its audience or budget.
5. **Turn it on** when you are ready.

```prompt
Copy my Reddit campaign "Spring sale" as "Spring sale, new audience".
Show me the preview first.
```

> [!WARNING]
> A copy brings its own budgets. If the original and the copy both run, they can spend twice as much as before.

## Tools

| Tool | What it does |
| --- | --- |
| `campaign_duplicate` | Copies a campaign with its ad groups and ads |
| `ad_group_duplicate` | Copies an ad group, ad set, ad squad or line item with its ads |
| `ad_duplicate` | Copies one ad with its creative |

- **Another place:** `to_campaign_id` and `to_ad_group_id` put the copy into another campaign or ad group of the same account. For a single Meta ad, name the ad set.
- **How deep:** `include` is `ads`, `ad_groups` or `nothing`. On eBay, `ads` also copies ad groups, keywords and listings. `ad_groups` copies only the campaign settings on eBay and LinkedIn.
- **On or off:** the copy itself is paused. What is inside keeps its setting, so it runs once you turn the copy on.
- **Dates:** future dates are kept, and a start in the past is moved to now. If the original has ended, pass `start_time` and `end_time`.
- **Size:** one approval copies up to 50 objects.

If the platform refuses a part, the rest is still copied. The result lists what is missing and why. If the platform gave no clear answer, the result says that the copy may exist. Check it on the platform before you copy that part again.

Adport stops when three copies in a row fail for a reason that concerns the next one too, such as a rate limit, missing access or no clear answer.

## What each platform copies

| Platform | Campaign | Ad group | Ad | Cannot be copied |
| --- | --- | --- | --- | --- |
| Google Ads | Yes | Yes | Yes | Performance Max, Demand Gen, video, app, hotel and smart campaigns, expanded text ads |
| Meta | Yes | Yes | Yes | Ad sets that name no advertiser or payer in the EU |
| TikTok | Yes | Yes | Yes | Old Smart+ campaigns, reach and frequency, Promote |
| Microsoft | Yes | Yes | Yes | Performance Max, app and hotel campaigns, suspended campaigns, campaigns with a lifetime budget, disapproved keywords |
| Apple Ads | Yes | Yes | Yes | Campaigns without a daily budget or paid per install |
| Reddit | Yes | Yes | Yes | Ad groups moved to a campaign with another objective |
| Snapchat | Yes | Yes | Yes | Reach and frequency, minimum ROAS bids |
| Pinterest | Yes | Yes | Yes | Old objectives, parts that Pinterest creates itself for Performance+ |
| LinkedIn | Yes | No such level | Yes | Political campaigns, reserved ad space |
| Spotify | Yes | Yes | Yes | Reserved ad sets, catalog ads |
| X | Yes | Yes | Into another line item | Drafts, campaigns that share one budget between line items |
| OpenAI Ads | Yes | Yes | Yes | Agent, lead and hotel campaigns |
| Gravity | Yes | Yes | Yes | Campaigns without an ad group |
| eBay | Priority campaigns | No | No | General and offsite campaigns |

The preview says so before you approve, and names settings that are left out.

## Good to know

- **Nothing is reset or moved.** The original stays as it is, with its results. The copy starts without any history.
- **Reviews start again.** Most platforms review every new ad, also when it is a copy.
- **Shared budgets and audiences** are used by both. Adport does not copy them.
- **Bids** are copied too. The preview names each one, such as a CPC bid or a target CPA. Where keywords or product groups have bids of their own, it shows the highest one. Your budget limit applies to all of them.
- **Apple Ads keywords** are copied with their own bids. The preview shows how many there are, and the highest bid of each ad group.
- **X posts have no paused state.** Adport therefore only copies a post into a line item that is paused.
- **eBay cannot create a paused campaign.** Adport creates the copy empty, so it cannot spend, pauses it and then adds your listings. This can take a few minutes.
- **Gravity** needs an ad group in every campaign, so the first one is always copied with it.
