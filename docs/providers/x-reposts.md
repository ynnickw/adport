# X Ads reposts

Promote a post by another X user who has given permission. X makes a copy for ads, and the original stays unchanged.

## Before you start

The other user must already have given your ad account permission in X. It appears as `RETWEETS_ONLY` in `x_promotable_users`. Adport cannot request or grant this permission.

The ad account also needs exactly one profile with `FULL` access. It receives the copy.

## Promote a repost

1. **Find the author** with `x_promotable_users`.
2. **Find the original posts** with `x_published_posts` or `x_get_published_post` and the author's `user_id`.
3. **Check your selection** with `x_repost_promotion_context`. Supply the author's `user_id`, the `line_item_id` and 1 to 50 `tweet_ids`.
4. **Preview and approve** with `x_create_repost_promotions`. Pass the same selection, `expected_context_hash`, `acknowledge_active_associations: true` and `acknowledge_new_published_copies: true`.
5. **Look at the copies** before the ads run.

The preview shows the text of each original, the profile that receives the copy and the status of the campaign and line item.

> [!WARNING]
> Each approval publishes new copies. Adport cannot tell whether you promoted the same original before, so check your existing ads first.

> [!IMPORTANT]
> X creates the ads as active. With the paused-creation rule on, the line item itself must be paused. A paused campaign is not enough.

## View or remove the ads

Use `x_promoted_posts` with your own profile to see the copies. `x_delete_promoted_post` removes one ad. The original, the copy and the media stay. See [Posts](x-posts.md#stop-promoting-a-post).

You cannot rename or edit someone else's original.

## If something goes wrong

A large selection can take longer than your assistant waits, or reach X's rate limit. No answer does not mean that nothing happened.

1. **Do not repeat the request.** The approval cannot be used again.
2. **Check your ads** in the line item and the history in Adport.
3. **Compare the result.** It lists confirmed copies, reported IDs, and originals that are unclear or were not tried.
4. **Prepare a new selection** with only the posts that are missing.

Adport does not undo copies that were already made. After an error it starts no new requests, but lets the ones that are running finish.

## Technical details

<!-- accordion -->

### Which ID is which

Each result links three IDs: `source_tweet_id → copied_tweet_id → promoted_tweet_id`. They are the original, the copy and the ad. The `tweet_id` X returns is the copy.

Adport sends one original per request, with at most four requests at a time, so it never has to guess which copy belongs to which original. If X returns conflicting answers, all affected results are marked as not confirmed.

### What is checked

- **Before each request:** the original, both profiles, and the line item and campaign settings.
- **After each request:** the ad, the copy, its author and that it is for ads only.
- **Not checked:** whether the copy's text and media look exactly like the original.

Existing budgets count towards your limits. No budget or status of the campaign or line item is changed. X has no test mode or lock for this, and decides about eligibility itself.

### What was tested

Reposts are tested with example data only. They are not confirmed with a live X account or in Claude and ChatGPT. The [promotion reference](https://github.com/xdevplatform/docs/blob/570f918c5c2bdcdab8b6c5c838babc23962f30b9/x-ads-api/campaign-management/reference.mdx) and [post reference](https://github.com/xdevplatform/docs/blob/a9226e1066661622a1e4f9528888927cb3d31c2a/x-ads-api/creatives/reference.mdx) were checked on 2026-11-06.

<!-- /accordion -->
