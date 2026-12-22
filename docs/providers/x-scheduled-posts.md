# X Ads scheduled posts

Schedule a post that only runs as an ad, connect it to a line item before it is published, and change or cancel it in time.

## Schedule a post

1. **Check the post** with `x_scheduled_post_context`. Supply the author as `as_user_id`, text or media, an optional card and name, and the time as `scheduled_at`.
2. **Preview and approve it** with `x_create_scheduled_post`. Pass the same fields, `expected_context_hash` and `acknowledge_automatic_publication: true`.
3. **See your schedule** with `x_scheduled_posts` and the author's `user_id`.

> [!WARNING]
> X publishes the post automatically at the scheduled time. Scheduling is not a pause.

- **Time:** use a full minute in UTC, such as `2026-12-08T12:34:00Z`. Adport rejects seconds, because X ignores them.
- **Earliest and latest:** at least 15 minutes and at most one year ahead. The 15 minutes are Adport's margin for the review, the year is X's limit.
- **Author and media:** the profile needs `FULL` access, your X user must be allowed to write for it, and media must be ready in the library.
- **Ads only:** organic posts and turning a draft into a scheduled post are not covered.

## Change or cancel it

Read the post with `x_get_scheduled_post` first. It returns the `snapshot_hash` you pass as `expected_snapshot_hash`.

| Tool | What it does |
| --- | --- |
| `x_update_scheduled_post` | Changes the text, name, time, media or card. Needs `acknowledge_automatic_publication: true` |
| `x_delete_scheduled_post` | Cancels the post for good. Needs `acknowledge_permanent_deletion: true` |

- **Fields you leave out** stay as they are.
- **To remove an attachment,** send `media_keys: []` or `card_uri: null`. Text or media must remain.
- **If ads use the post,** a change affects them too. The preview lists them, and you confirm with `acknowledge_shared_effects: true`.
- **Before you cancel,** remove its scheduled ads. You can only cancel a post that is not published yet. Its media stays.

## Connect it to an ad

1. **Check the post and line item** with `x_scheduled_promotion_context`. Supply `user_id`, `scheduled_tweet_id` and `line_item_id`.
2. **Preview and approve** with `x_create_scheduled_promoted_post`. Pass `expected_context_hash` and `acknowledge_automatic_promotion: true`.
3. **See the scheduled ads** with `x_scheduled_promoted_posts`, or read one with `x_get_scheduled_promoted_post`.

> [!IMPORTANT]
> A scheduled ad cannot be paused. With the paused-creation rule on, the line item itself must be paused. A paused campaign is not enough. After publication, the ad can run as soon as its line item and campaign allow it.

### Remove the ad

Before the publication time, use `x_delete_scheduled_promoted_post` with the ad's ID (`scheduled_promoted_tweet_id`) and the current `expected_context_hash`. This removes only the ad. The post is still published.

After publication, the ad is an ordinary one. Find and remove it as described in [Posts](x-posts.md#stop-promoting-a-post).

## Technical details

<!-- accordion -->

### Three different IDs

The scheduled post, the scheduled ad and the published post (`tweet_id`) each have their own ID. Do not use the ID of a scheduled ad as the ID of a promoted post.

### Lists and previews

Lists continue with **Load more** and `cursor`. A page loads up to forty media files, four at a time. If a preview is missing, the text stays. Use `include_media: false` for a shorter list. Adport does not check how a card looks.

### How changes are checked

- Adport checks the author, permission and media again when you approve.
- It must be able to list all scheduled ads of a post within ten pages. If not, it refuses the change.
- After a change, it reads the post again. If X rewrote a link or something cannot be confirmed, the result says so.
- A cancellation is confirmed when X answers `DELETED` and the post is no longer found (HTTP 404). A permission error does not count.
- If the result is unclear, you get the known IDs and nothing is repeated.

The hash is not a lock in X. Existing budgets count towards your limits, and no budget or status of the campaign or line item is changed. X checks content and eligibility itself, not in the preview.

### What was tested

Scheduling is tested with example data only. It is not confirmed with a live X account or in Claude and ChatGPT. The [post reference](https://github.com/xdevplatform/docs/blob/a9226e1066661622a1e4f9528888927cb3d31c2a/x-ads-api/creatives/reference.mdx), [campaign reference](https://github.com/xdevplatform/docs/blob/570f918c5c2bdcdab8b6c5c838babc23962f30b9/x-ads-api/campaign-management/reference.mdx) and [X's Python SDK](https://github.com/xdevplatform/twitter-python-ads-sdk/blob/a3dd5819341e77aa469d0b4b3399f0bcd028c80c/twitter_ads/creative.py) were checked on 2026-11-06.

<!-- /accordion -->
