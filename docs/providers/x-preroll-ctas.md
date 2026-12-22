# X Ads preroll buttons

Add a button with a link to your X preroll video ads, change it or remove it. One setting applies to the whole line item.

> [!WARNING]
> A button belongs to the line item, not to one ad. A change affects all its current and future preroll ads, including running ones.

## Add a button

1. **Check the line item** with `x_preroll_cta_context`. Supply `line_item_id`, `call_to_action` and `call_to_action_url`.
2. **Preview and approve** with `x_create_preroll_cta`. Pass the same selection, the returned `context_hash` as `expected_context_hash`, and `acknowledge_ad_group_scope: true`.

Choose one of X's five buttons. You cannot write your own text.

| Button | Value |
| --- | --- |
| Go to | `GO_TO` |
| See more | `SEE_MORE` |
| Shop | `SHOP` |
| Visit site | `VISIT_SITE` |
| Watch now | `WATCH_NOW` |

- **Link:** a complete `http` or `https` address without a login in it.
- **Objective:** the line item and campaign must use `PREROLL_VIEWS` and must not be drafts.
- **Paused first:** with the paused-creation rule on, the line item itself must be paused. Adport does not pause it for you.
- **One button:** if the line item already has one, change it instead.

## Change or remove a button

| Tool | What it does |
| --- | --- |
| `x_preroll_ctas` | Lists the buttons of the account or of one line item |
| `x_get_preroll_cta` | Reads one button and returns the hash you need to change it |
| `x_update_preroll_cta` | Changes the button, the link or both |
| `x_delete_preroll_cta` | Removes the button |

Both changes need `expected_context_hash` and `acknowledge_ad_group_scope: true`. What you do not mention stays as it is.

Removing a button does not pause the ads. Ads, media and other buttons stay.

## Technical details

<!-- accordion -->

### If the tools are missing

The Standard [tool profile](../concepts.md) in Adport Cloud can hide these tools. `capabilities_list` explains what your connection can use. It does not turn tools on.

### Lists

A page has up to 50 buttons and continues with `cursor` or **Load more**. Use `x_get_preroll_cta` with the `preroll_call_to_action_id` for the details. A button type Adport does not know stays visible and is kept when you only change the link.

### What the hash covers

The hash covers the button, the line item and campaign settings, and all active buttons of the line item. Adport reads up to ten pages of 200 buttons. If the list is incomplete or contradictory, it makes no change. The hash does not list the ads that use the button, and it is not a lock in X.

### How changes are checked

Only changed fields are sent, and a request without changes creates no approval. Afterwards, Adport reads the button, the line item and the remaining buttons again. If the result is unclear, it returns the known IDs and does not try again.

Status and budgets stay the same. Existing budgets count towards your limits. A saved button does not prove how or where X shows it.

### What was tested

Buttons are tested with example data only. Changes are not confirmed live or in Claude and ChatGPT. [X's reference](https://docs.x.com/x-ads-api/creatives/reference#preroll-call-to-actions) and its [source](https://github.com/xdevplatform/docs/blob/09e643bc80f16cfbbee3340db214e682daec4e97/x-ads-api/creatives/reference.mdx) were checked on 2026-11-06.

<!-- /accordion -->
