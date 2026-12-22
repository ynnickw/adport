# X Ads posts

Publish a post that only runs as an ad, promote existing posts with a line item and remove them again without deleting the post.

## Publish a post for ads

1. **Look at existing posts** with `x_published_posts`, or read one with `x_get_published_post`. Supply the `user_id` of the author.
2. **Check the new post** with `x_post_creation_context`. Supply the author, text, optional name, media or card, and reply setting.
3. **Preview and approve it** with `x_create_promoted_only_post`. Pass the same fields, the returned hash as `expected_context_hash`, and `confirm_publication: true`.
4. **Open the published post** and check text and media before you promote it.

> [!WARNING]
> This publishes a real post. It does not appear in your public timeline or reach followers, but it is not a draft.

- **Author:** the profile needs `FULL` access for ads, and your X user must be allowed to write for it.
- **Media** must be ready in the account's library. See [Upload media](x-creatives.md#upload-media).
- **Drafts** are not turned into posts. They stay as they are.
- **To publish later,** use a [scheduled post](x-scheduled-posts.md). Organic posts are not covered.

### Rename a post

`x_rename_published_post` changes only the name, not the text or media. To change those, publish a new post. It needs the current `expected_snapshot_hash`.

## Promote posts

1. **Check the posts** with `x_promotion_context`. Supply the `line_item_id`, the author's `user_id` and 1 to 50 `tweet_ids`.
2. **Review** the text, the status of the campaign and line item, and ads that already exist. Posts that are already promoted there are rejected.
3. **Preview and approve** with `x_create_promoted_posts`. Pass `expected_context_hash` and `acknowledge_active_associations: true`.
4. **See the ads** with `x_promoted_posts`, or read one with `x_get_promoted_post`.

> [!IMPORTANT]
> X creates these ads as active, and they cannot be paused one by one. With the paused-creation rule on, the line item itself must be paused. A paused campaign is not enough. With the rule off, an ad can start as soon as its line item and campaign allow it.

Promoting a post changes no budget and no status of the campaign or line item.

## Stop promoting a post

`x_delete_promoted_post` removes one ad. The post, its media and its other ads stay. To promote it again, start with a new check and approval.

Use the ID of the ad (`promoted_tweet_id`), not the ID of the post (`tweet_id`), and the current `expected_context_hash`.

## Related ways to promote

- [Reposts](x-reposts.md): promote a post of another authorized user.
- [Scheduled posts](x-scheduled-posts.md): prepare a post and its ad for a later time.
- [Profile ads](x-promoted-accounts.md): promote a profile.

## Technical details

<!-- accordion -->

### How publication is checked

Adport calls `POST accounts/:account_id/tweet` with `nullcast=true`. X's answer leaves out some settings, so Adport reads the post again and checks the author, the ads-only setting, the reply setting and the name.

- **Text:** X can rewrite links. The result says whether the text is exactly what you sent.
- **Media:** Adport checks the source file, not how the published post looks.
- **If the result is unclear,** Adport keeps the ID and does not publish again. An earlier unclear upload is not repeated either.

### Status after removal

A removed ad has `deleted=true`, but X can still return `entity_status=ACTIVE` for it. X's own interface shows it as paused. Adport shows **DISASSOCIATED**.

### Lists

Both lists continue with **Load more**. With `user_id`, the ad list also loads the posts of that author. If that fails, the ads stay visible with a warning. An active ad does not prove that it is being shown.

### What the hashes cover

A hash marks the state you reviewed, and Adport checks it again when you approve. It does not lock anything in X. X has no test mode for these changes and decides itself about the objective, content and account. Existing budgets count towards your limits.

### What was tested

Publishing and promoting are tested with example data only. They are not confirmed with a live X account or in Claude and ChatGPT. X's documentation for [posts](https://github.com/xdevplatform/docs/blob/a9226e1066661622a1e4f9528888927cb3d31c2a/x-ads-api/creatives/reference.mdx) and [campaigns](https://github.com/xdevplatform/docs/blob/570f918c5c2bdcdab8b6c5c838babc23962f30b9/x-ads-api/campaign-management/reference.mdx) was checked on 2026-11-06.

<!-- /accordion -->
