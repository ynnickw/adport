# TikTok audience sharing

Give another advertiser access to one of your TikTok audiences, or take that access back.

## Before you start

- **Both advertisers** must be connected and enabled in the same Adport project, and in the same TikTok Business Center.
- **Your role** for the source advertiser must be `ADMIN` or `OPERATOR`.
- **The audience** must be yours, available and not expiring.

You can share Customer File, Engagement, App Activity, Website and Lookalike audiences. Adport rejects other types.

## Share an audience

1. **See who has access.** Call `tiktok_custom_audience_shares` with the source `account_id`, one to ten `custom_audience_ids` and one to ten `shared_advertiser_ids`.
2. **Check the request.** Call `tiktok_audience_sharing_context` with the same selection, the `bc_id` and `action: "SHARE"`.
3. **Preview** `tiktok_share_custom_audiences` with those fields, the `expected_context_hash` and `acknowledge_recipient_access: true`. Then approve it.
4. **Check the result.** Look at the shares and the audience's status before you use it in an ad group.

Sharing does not upload customer data, change targeting or start ads. To choose a different advertiser, you need a new preview.

## Stop sharing

You can remove one advertiser from one audience at a time.

1. **Check the request.** Call `tiktok_audience_sharing_context` with `action: "UNSHARE"` and the audience and advertiser.
2. **Preview** `tiktok_unshare_custom_audience` with `custom_audience_id`, `shared_advertiser_id`, `bc_id`, `expected_context_hash` and `acknowledge_shared_effects: true`. Then approve it.

> [!WARNING]
> Ads that target the shared audience can be affected. They are not paused.

The audience, its customer data and all other shares stay. This also works when the audience is unavailable or expiring.

## Tools

| Tool | What it does |
| --- | --- |
| `tiktok_custom_audience_shares` | Shows the sharing status for the advertisers you name |
| `tiktok_audience_sharing_context` | Checks accounts, role, audiences and current shares |
| `tiktok_share_custom_audiences` | Shares audiences |
| `tiktok_unshare_custom_audience` | Stops one share |

## Technical details

<!-- accordion -->

### Accounts and permissions

[Protected accounts](../approving-changes.md#the-default-limits) apply to the source and to every receiving advertiser. The approval is tied to all of them.

Adport confirms that each advertiser is in the Business Center with `bc/asset/get`. That does not mean that the Business Center owns the advertiser. TikTok applies its own sharing rules when you approve.

### Audience types

TikTok uses the type `Website Audience` for website traffic. Its overview also mentions segment sharing, but does not document the matching type, so Adport does not support it.

### How the result is checked

- Audience, role, accounts and current shares are checked again when you approve. TikTok offers no lock.
- An audience that is already shared with an advertiser is rejected, not shared again.
- TikTok answers `code: 0` without details. Adport therefore looks up each share in the sharing log and checks that other shares are unchanged.
- If only part of a request worked, the error lists what is known. Nothing is sent again. Check the shares and start with a new selection.
- A share in the log does not prove matches, targeting or delivery.

Names and IDs of other recipients are left out of the results. If TikTok's sharing list is incomplete, Adport does not treat it as empty.

### What was tested

Requests were checked on 2026-11-06 against TikTok's [SDK](https://github.com/tiktok/tiktok-business-api-sdk/tree/f809c396520df2d7b201a9ccc5378d822b728ed3) and its [sharing](https://business-api.tiktok.com/portal/docs?id=1740245803888706), [cancellation](https://business-api.tiktok.com/portal/docs?id=1740245829978113), [sharing log](https://business-api.tiktok.com/portal/docs?id=1740245827044354) and [Business Center asset](https://business-api.tiktok.com/portal/docs?id=1739432717798401) references. Tests use simulated responses. They do not prove live sharing or use in Claude and ChatGPT.

<!-- /accordion -->
