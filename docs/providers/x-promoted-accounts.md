# X Ads promoted accounts

Promote an X profile to gain followers. The profile stays live as it is: these tools do not edit it, upload artwork or publish a post.

## Promote a profile

1. **Find a line item** with `x_list_line_items`. It needs the objective `FOLLOWERS` and the product type `PROMOTED_ACCOUNT`.
2. **Choose the profile** with `x_promotable_users`. It needs `FULL` access.
3. **Check both** with `x_promoted_account_context`. Supply the account, line item and `user_id`.
4. **Preview and approve** with `x_create_promoted_account`. Pass the returned hash as `expected_context_hash`, `acknowledge_active_association: true` and `acknowledge_live_profile: true`.

> [!IMPORTANT]
> X creates the ad as active, and it cannot be paused on its own. With the paused-creation rule on, the line item itself must be paused. A paused campaign is not enough.

A profile that is already promoted in the line item is rejected. Budgets and settings of the line item and campaign stay the same.

## View or remove profile ads

| Tool | What it does |
| --- | --- |
| `x_promoted_accounts` | Lists the profile ads of one line item, with links to the profiles |
| `x_get_promoted_account` | Reads one, including removed ones, and returns its `context_hash` |
| `x_delete_promoted_account` | Removes one when the change is applied |

Removing the ad keeps the profile, its posts and your other ads. There is no way to rename, edit or pause a profile ad.

## Technical details

<!-- accordion -->

### IDs and status

The promoted account ID is the ad. The `user_id` is the profile. A removed ad has `deleted: true`, but X can still return `entity_status: ACTIVE` for it.

### What the hash covers

The hash covers the profile's identity, its `FULL` access, the line item and campaign settings, and the profile ads that already exist. If one changes, you need a new check and preview. It does not cover the text or images of the live profile.

Adport must be able to read the complete lists of profiles and ads. If X's page data is missing or repeats, it does not assume that a profile is not promoted yet.

### How changes are checked

After a change, Adport reads the ad, line item and campaign again. If the result is unclear, it returns the known IDs, uses up the approval and does not try again. Existing budgets count towards your limits. X decides about eligibility, and the preview is not a check by X.

### If a tool is missing

In Adport Cloud, the [project, connection profile and permissions](../concepts.md) decide which tools your assistant sees. Asking which tools exist does not turn them on.

### What was tested

Profile ads are tested with example data only. They are not confirmed with a live X account or in Claude and ChatGPT.

Reference: [X campaign management](https://docs.x.com/x-ads-api/campaign-management/reference), checked against [X's documentation source](https://github.com/xdevplatform/docs/blob/09e643bc80f16cfbbee3340db214e682daec4e97/x-ads-api/campaign-management/reference.mdx).

<!-- /accordion -->
