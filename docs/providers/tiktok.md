# TikTok automated rules and Pixels

See what your TikTok automated rules do and when they ran, manage Pixel settings, and fix a missing Pixel permission.

## Automated rules

You can read existing rules and their history. Adport does not run rules or send notifications.

| Tool | What it does |
| --- | --- |
| `tiktok_automated_rules` | Lists rules. Filter by status, rule ID, name or level |
| `tiktok_get_automated_rules` | Reads the rules you name, up to 100 |
| `tiktok_automated_rule_results` | Lists when rules ran. Filter also by action and time |
| `tiktok_automated_rule_result_details` | Shows the details of a run |

- **Times** in history filters are UTC, in the format `YYYY-MM-DD HH:MM:SS`. Give a start and an end.
- **Pages** hold up to 100 rows. Use **Load more** or `next_page` to continue.
- **A missing rule ID** does not prove that the rule does not exist.

### Rules are read-only

You cannot create, change or delete automated rules through Adport.

TikTok's [rules documentation](https://business-api.tiktok.com/portal/docs?id=1738767670852610) limits creation to direct advertisers and excludes software platforms that manage several advertisers. It also sends notifications to the developer's registered email address, not to you.

The general tools `tiktok_api_create`, `tiktok_api_update` and `tiktok_api_delete` reject changes to `optimizer/rule/*` too. A rule can change budgets and bids later, and a check at the time of approval cannot limit that.

## Pixels

| Tool | What it does |
| --- | --- |
| `tiktok_pixels` | Lists Pixels, at most 20 per page |
| `tiktok_get_pixel` | Reads one Pixel and its `configuration_hash` |
| `tiktok_pixel_event_stats` | Returns TikTok's event statistics for up to 20 Pixels and a date range |
| `tiktok_create_pixel` | Creates a Pixel with a name, category and partner |
| `tiktok_update_pixel` | Changes the name or the email and phone matching |

Creating or changing a Pixel does not install code on your website, send events or change ad delivery. TikTok's API has no way to delete a Pixel. To send sales or leads to TikTok, see [Conversions from your server](tiktok-events.md).

### Change a Pixel

1. **Read it** with `tiktok_get_pixel` and keep the `configuration_hash`.
2. **Preview the change** with `tiktok_update_pixel`. A new name leaves email and phone matching as they are.
3. **To change matching,** supply both values in `advanced_matching_fields`.
4. **Approve it.** If the Pixel has changed since you read it, Adport rejects the change.

A new Pixel starts with TikTok's default matching settings. Check them before you install tracking.

### Pixel permission recovery

Campaigns can work while Pixels fail with error `40001`. The sign-in is valid, but something does not allow access to Pixels. This does not mean that the account has no Pixels.

1. **Check the developer app.** TikTok must have approved it for Pixel and measurement access. For Adport Cloud, only the app's owner can request this in TikTok's developer portal.
2. **Check the advertiser.** Your TikTok user needs access to its Pixels.
3. **Connect again.** In Adport Cloud, open **Ad platforms** and choose **Reconnect** in the **TikTok Ads** row or its **Manage** menu. On the command line, run `adport connect tiktok`.
4. **Select the same advertiser** after you authorize.

> [!IMPORTANT]
> Connecting again cannot add a permission that TikTok has not approved for the app.

### Profile permission recovery

Every ad is posted from a TikTok profile, which TikTok calls an identity. Campaigns, ad groups and uploads can work while `tiktok_identities` fails with error `40001`. TikTok then has not allowed the app to read your profiles, and you cannot look up the profile ID that `tiktok_create_ads` needs.

Follow the steps for [Pixel permission recovery](#pixel-permission-recovery), but ask TikTok to approve the app for reading identities. The error shows TikTok's own reason.

### Creative permission recovery

TikTok approves some features for ads separately. Without them, a request fails with error `40001`:

| What fails | Permission the app needs | Until then |
| --- | --- | --- |
| Automatic cover for a video ad | Generate thumbnails for videos | Pass your own cover in `image_ids` |
| `tiktok_music` | Read music library | No carousel ads without a known `music_id` |
| Upgraded Smart+ lead ads, ads from a TikTok profile and ads without `call_to_action` | CTA recommendation | Use a custom identity and name a `call_to_action`. Lead ads have to wait |

After TikTok approves the permission, connect again as described in [Pixel permission recovery](#pixel-permission-recovery).

## Technical details

<!-- accordion -->

### Rule endpoints and details

| Tool | Endpoint (v1.3) |
| --- | --- |
| `tiktok_automated_rules` | `GET /optimizer/rule/list/` |
| `tiktok_get_automated_rules` | `GET /optimizer/rule/get/` |
| `tiktok_automated_rule_results` | `GET /optimizer/rule/result/list/` |
| `tiktok_automated_rule_result_details` | `GET /optimizer/rule/result/get/` |

- Lists return `page_info` and say whether they are complete. Run details have no such marker.
- TikTok spells the history filter for lifetime budget `LIFERIME_BUDGET`. Adport keeps that spelling. It has not been confirmed with a live advertiser.

### Pixel permission error

The error comes from `pixel/list` and also affects Pixel selection for audiences and catalogs. It does not show whether the app permission or the advertiser access is missing. Adport does not repeat the denied read, widen access, install tracking or send events.

### Pixel fields

- `tiktok_pixels` filters by `pixel_id`, `code`, `name` and `filtering.available_for_catalog_only`, and sorts with `order_by`.
- The `configuration_hash` covers the advertiser, Pixel ID, name, code, category, partner and matching settings. If the matching settings cannot be read, Adport rejects the update.
- `tiktok_pixel_event_stats` sends `pixel_ids` and `date_range`, and returns TikTok's own totals. Adport adds no counts or attribution of its own.
- Adport reads a Pixel again after a change. If the result is unclear, check it by ID before you try again.

### What was tested

Rule requests and responses were checked on 2026-11-05 against TikTok's documentation and [official SDK](https://github.com/tiktok/tiktok-business-api-sdk/tree/f809c396520df2d7b201a9ccc5378d822b728ed3/yml_files), using test data. Pixel formats follow the SDK's [`pixel_list.yml`](https://github.com/tiktok/tiktok-business-api-sdk/blob/f809c396520df2d7b201a9ccc5378d822b728ed3/yml_files/pixel_list.yml), [`pixel_create.yml`](https://github.com/tiktok/tiktok-business-api-sdk/blob/f809c396520df2d7b201a9ccc5378d822b728ed3/yml_files/pixel_create.yml), [`pixel_update.yml`](https://github.com/tiktok/tiktok-business-api-sdk/blob/f809c396520df2d7b201a9ccc5378d822b728ed3/yml_files/pixel_update.yml) and [`pixel_event_stats.yml`](https://github.com/tiktok/tiktok-business-api-sdk/blob/f809c396520df2d7b201a9ccc5378d822b728ed3/yml_files/pixel_event_stats.yml).

These tests do not prove success with a live advertiser.

<!-- /accordion -->
