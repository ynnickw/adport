# X Ads Account Media

See which ads use a file in X Account Media, remove those ads one by one, and then delete the file safely.

## Delete a file

1. **Find the file** with `x_account_media` or `x_get_account_media`.
2. **Check where it is used** with `x_account_media_usage`. Supply `account_id` and `account_media_id`. Look at the list of ads and at `can_delete`.
3. **Remove the ads** that still use it. Read each one with `x_get_media_creative` and remove it with `x_delete_media_creative`. Each removal needs its own approval.
4. **Check the usage again.** It returns a new `context_hash`.
5. **Preview the deletion** with `x_delete_account_media`. Pass `account_media_id`, `expected_context_hash` and `acknowledge_source_deletion: true`.
6. **Approve it,** then read the file again to confirm.

> [!WARNING]
> An ad under a paused or deleted line item still counts as long as it has `deleted: false`. Remove it before you delete the file.

Deleting a file is not a way to pause ads. Adport never removes the ads for you, and does not combine both steps in one approval.

## What stays

The deletion only affects the entry in Account Media. It does not touch:

- the X media library or your Adport files
- posts
- the status or budget of line items and campaigns

Adport cannot tell whether X keeps a copy of the file or can restore it.

## If the tools are missing

In Adport Cloud, `x_account_media_usage` and `x_delete_account_media` need the **Full** [tool profile](../concepts.md). The button **Delete asset** only appears when all uses are known and no ad uses the file. Read-only connections do not show it.

## Technical details

<!-- accordion -->

### How usage is found

X cannot filter ads by file. Adport therefore reads all direct-media ads in the account with `with_deleted=true`, also those under deleted line items. It reads up to ten pages of 1,000 ads. If the list is longer, incomplete or contradictory, it stops. A partial result never allows a deletion.

### Many ads

The result shows 50 ads, or up to 100 with `reference_limit`. If `references_truncated` is true, call the tool again with `next_reference_offset` as `reference_offset` and the same `expected_context_hash`. `reference_total` and `can_delete` always cover all ads.

### What the hash covers

The hash covers the file's configuration and every ad that uses it. Adport reads both again at the preview and when you approve. X offers no lock, so someone else can still make a change after that.

### If the result is unclear

Adport sends the deletion once, reads the file again and checks that the ads did not change. If something cannot be confirmed, it returns the ID and the approval is used up. Check the file in X before you start again.

### What is not covered

X's reference does not document how to create or change Account Media with the API. Adport therefore does not create, replace or register files there, and does not create VAST ads.

### What was tested

Usage checks and deletion are tested with example data only. They are not confirmed live or in Claude and ChatGPT. The available X account is rejected and has no files.

References, checked on 2026-11-06: [Account Media](https://docs.x.com/x-ads-api/creatives/reference#account-media), [Media Creatives](https://docs.x.com/x-ads-api/campaign-management/reference#media-creatives) and the [documentation source](https://github.com/xdevplatform/docs/tree/09e643bc80f16cfbbee3340db214e682daec4e97).

<!-- /accordion -->
