# X Ads line items and targeting

Create campaigns and line items, change budgets and bids, and choose who sees your ads. X calls an ad group a line item.

## Look at your account

| Tool | What it does |
| --- | --- |
| `x_list_campaigns`, `x_get_campaign` | Lists campaigns, or reads one with its budget and funding |
| `x_list_line_items`, `x_get_line_item` | Lists line items, or reads one with its bid, budget and schedule |
| `x_list_funding_instruments` | Lists the funding sources a new campaign can use |
| `x_line_item_placements` | Shows which placements each product type allows |

## Create a campaign and a line item

1. **Create the campaign** with `x_create_campaign`. It needs an existing funding source and starts paused.
2. **Create the line item** with `x_create_line_item`. Choose the objective, product, placements, start and end. It also starts paused.
3. **Set the targeting** while the line item is paused.
4. **Add an ad,** for example a [post](x-posts.md), then activate the line item and campaign.

- **One type per campaign:** all line items in a campaign must use the same objective and product.
- **Budgets on line items:** the campaign must use `LINE_ITEM` budgets, as campaigns created by Adport do. It cannot be a draft.
- **App objectives** need an app store ID.
- **Publisher network** placements need your domain and IAB categories.

### Optimize for website conversions

The goal `WEBSITE_CONVERSIONS` needs a conversion event. Read it with `x_get_web_event_tag`. Pass its ID as `primary_web_event_tag` and its hash as `expected_web_event_tag_hash`.

You can only choose the event when you create the line item. Adport cannot change it later. An active status in X does not prove that the event measures correctly.

## Change campaigns and line items

| Tool | What it changes |
| --- | --- |
| `x_set_campaign_status`, `x_set_line_item_status` | Pauses or activates |
| `x_set_budget` | An existing daily or total campaign budget |
| `x_set_line_item_budget` | An existing daily or total cap of a line item |
| `x_set_line_item_bidding` | The bidding strategy `AUTO`, `MAX` or `TARGET`, and the bid |
| `x_update_line_item` | Name, start and end |
| `x_set_line_item_schedule` | Only the start and end. An end can be moved but not removed |
| `campaign_rename`, `ad_group_rename` | The name of a campaign or a line item. Set `provider` to `x` |
| `x_delete_line_item` | Deletes the line item. Remove its ads first |
| `x_delete_campaign` | Deletes the campaign permanently. Delete its line items first, because X does not do it for you |

Settings you leave out stay as they are.

> [!NOTE]
> With `AUTO`, X ignores a bid amount. Adport therefore rejects a bid cap with `AUTO`, and does not replace an existing bid limit with `AUTO`.

## Change targeting

1. **Read the current targeting** with `x_targeting_criteria`.
2. **Find new values** with `x_targeting_options`.
3. **Preview the change.** Use `x_update_targeting` for several changes at once, up to 500 on one line item. They succeed or fail together.
4. **Approve it** after you have checked the locations and audiences.

> [!WARNING]
> New targeting works immediately on an active line item. Adport warns you if you remove the last included location.

`x_targeting_options` covers these choices:

| Audience | Place and language | Device |
| --- | --- | --- |
| Interests | Locations | Devices |
| Events | Languages | Platforms |
| Conversations | TV markets | Platform versions |
| TV shows | | Network operators |
| App store categories | | |

`x_add_targeting_criterion` and `x_remove_targeting_criterion` change one entry. `x_get_targeting_criterion` reads one. All other targeting stays as it is.

- **Ages:** one age group per line item.
- **TV shows** need an included location.
- **Custom audiences** must be ready and available for targeting in the account.
- **App lists** can only be excluded, not included.

## Technical details

<!-- accordion -->

### Money

Budgets and bids are in micros: one million is one unit of the currency. X accounts have no currency of their own, so it comes from the campaign or funding source. `MAX` and `TARGET` only work with the objectives X documents for them.

### How changes are checked

- Adport checks that the line item belongs to the account and that the currency matches.
- After a change, it compares the ID, currency, status, requested settings and the budgets that should stay the same.
- If the result is unexpected or unclear, it returns the ID and does not try again. Check X first.
- A line item with an unknown product type cannot be deleted, because Adport cannot be sure that all its ads are gone.

### Conversion event hash

The hash covers the event's name, type, retargeting and attribution windows, not its tracking status. Adport reads the event again when you approve and rejects a deleted or changed one. The hash is never sent to X. Creating the line item installs no pixel and sends no event.

### Lists of targeting options

Some lists come in pages. For others, Adport says when the list may be cut off. A filter that X does not support is rejected. X can return more rows than you asked for, and Adport keeps them all.

### Targeting errors

Adport checks the final targeting for duplicates and missing requirements, and checks audiences, campaigns and authors in your account. X decides about everything else. If one entry fails, you get the known IDs and nothing is repeated.

### What was tested

- **2026-11-03, live:** reading placements, languages, locations, platform versions, campaigns and line items. X returned five Berlin locations for a requested two.
- **Not confirmed live:** changes to line items and targeting. The available X account is `REJECTED` and has no line items.

### X references

[Campaign management](https://docs.x.com/x-ads-api/campaign-management/reference). Line items were checked against X's documentation at commit `2f701ee04b362fffcc1dfee042b11b64ab884fda`.

<!-- /accordion -->
