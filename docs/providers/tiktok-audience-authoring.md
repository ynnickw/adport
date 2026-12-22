# TikTok rule and lookalike audiences

Reach people who visited your site, used your app or watched your videos, and find new people who resemble them.

## Create a rule audience

A rule audience collects people by what they did, such as completing a payment.

1. **Find the source.** `tiktok_audience_sources` lists the Pixels, apps, videos and other sources you can use.
2. **Write the rule.** Set `audience_type` and `rule_spec` with an `inclusion_rule_set`. Add an `exclusion_rule_set` to leave people out.
3. **Check it.** Pass the same selection to `tiktok_rule_audience_context` and keep the `context_hash`.
4. **Preview** `tiktok_create_rule_audience` with the selection, a `custom_audience_name`, `is_auto_refresh` and the hash as `expected_context_hash`.
5. **Approve it,** then wait. TikTok can take up to 48 hours to process the audience.

This does not start ads, change targeting or share the audience.

## Sources

| Source type | What you select |
| --- | --- |
| `PIXEL` | A Pixel ID |
| `APP` | An `app_id`, which is not the `app_platform_id` |
| `BUSINESS_ACCOUNT` | A TikTok Business Account, by its `core_user_id` |
| `ENGAGEMENT` | An ad group ID. Optional |
| `ENGAGEMENT_ORGANIC_VIDEO` | A public organic video |
| `ENGAGEMENT_LIVE_VIDEO` | A live video |
| `LEAD_GENERATION` | Nothing. The rule covers all your lead forms |
| `OFFLINE` | An offline event set |
| `TIKTOK_SHOP` | A TikTok Shop |

Lead form rules cannot name a source, and ad engagement rules may leave it out. The audience then includes all current **and future** sources, so you must set `acknowledge_all_event_sources: true`.

### Videos

Choose an identity first. `tiktok_identities` lists them. Video sources need an identity of type `TT_USER` or `BC_AUTH_TT`, and the second one also needs `identity_authorized_bc_id`.

TikTok only offers the 500 most recent organic posts.

## Rules and limits

| Setting | Limit |
| --- | --- |
| Clauses in one rule set | 20. A person needs to match only one |
| Sources | 100, or 10 for organic and live videos |
| Lookback for videos and Business Account events, except follows | 7, 14 or 30 days |
| Lookback for everything else | Also 60, 90 or 180 days |
| Audience expiry, `retention_in_days` | 1 to 365 days, optional |

### Filter by page or value

Add `parameter_filters` to a rule to narrow it. This example finds people who paid at least 25 on a checkout or purchase page:

```json
{
  "field": "EVENT",
  "operator": "EQ",
  "value": "PIXEL COMPLETE PAYMENT",
  "parameter_filters": [
    { "field": "URL", "operator": "CONTAINS", "values": ["/checkout", "/purchase"] },
    { "field": "VALUE", "operator": "IS_GREATER_THAN_OR_EQUAL_TO", "values": ["25.00"] }
  ]
}
```

| Field | Operators |
| --- | --- |
| `URL` | `CONTAINS`, `DOES_NOT_CONTAIN`, `EQ`, `NOT_EQUAL` |
| `CONTENT_TYPE`, `PRICE`, `VALUE`, `CONTENT_ID`, `CONTENT_CATEGORY` | The same, and `IS_LESS_THAN`, `IS_GREATER_THAN`, `IS_LESS_THAN_OR_EQUAL_TO`, `IS_GREATER_THAN_OR_EQUAL_TO` |

- **All conditions** of a rule must match. Within one condition, one matching value is enough.
- **Exclusion rules** remove the people who match them.
- **Limits:** one `URL` condition and ten others per rule, each with one to ten values of up to 100 characters.

## Create a lookalike audience

1. **Read the seed audience** with `tiktok_get_custom_audience` and keep its `snapshot_hash`.
2. **Preview** `tiktok_create_lookalike_audience` with the hash as `expected_source_snapshot_hash` and a `lookalike_spec`.
3. **Approve it** and wait for TikTok to process it.

The seed needs at least 100 matched people. It must be yours or shared with you, available, not expiring and not a lookalike itself.

| Field in `lookalike_spec` | What it sets |
| --- | --- |
| `source_audience_id` | The seed audience |
| `include_source` | Whether the seed's people are included |
| `mobile_os` | `ALL`, `ANDROID` or `IOS` |
| `placements` | Where the audience can be used |
| `location_ids` | Countries as two-letter ISO codes |
| `audience_size` | `NARROW`, `BALANCED` or `BROAD` |

### Refresh lookalikes

`tiktok_refresh_lookalike_audiences` updates 1 to 100 of your available lookalikes. Each needs its current `expected_snapshot_hash`.

> [!WARNING]
> A refresh can affect running ad groups and advertisers you share the audience with. Confirm it with `acknowledge_shared_effects: true`.

## After you approve

`ACCEPTED_FOR_PROCESSING` or **Processing pending** means that TikTok accepted the request. It does not mean that the audience is ready or how many people match. Read the same audience again later, and do not create a second one.

## Technical details

<!-- accordion -->

### API endpoints

| Tool | Endpoint (v1.3) |
| --- | --- |
| `tiktok_identities` | `GET /identity/get/` |
| `tiktok_audience_sources` | See the next table |
| `tiktok_rule_audience_context` | Reads the sources again and returns a hash |
| `tiktok_create_rule_audience` | `POST /dmp/custom_audience/rule/create/` |
| `tiktok_create_lookalike_audience` | `POST /dmp/custom_audience/lookalike/create/` |
| `tiktok_refresh_lookalike_audiences` | `POST /dmp/custom_audience/lookalike/update/` |

| Source type | Read from |
| --- | --- |
| `APP` | `app/list` |
| `BUSINESS_ACCOUNT` | `user/info`, after a check of the advertiser authorization |
| `ENGAGEMENT` | `adgroup/get` |
| `ENGAGEMENT_ORGANIC_VIDEO` | `identity/info`, `identity/video/get` |
| `ENGAGEMENT_LIVE_VIDEO` | `identity/info`, `identity/live/get` |
| `LEAD_GENERATION` | Advertiser authorization |
| `OFFLINE` | `offline/get` |
| `PIXEL` | `pixel/list` |
| `TIKTOK_SHOP` | `store/list` |

### Lists of sources and identities

- **Sources:** pages hold up to 20 rows. Pass `next_cursor` back as `cursor` with the same selection. You can filter with `source_ids`.
- **Identities:** pages hold up to 100 rows, with `page`, `page_size` and `next_page`. The rows are in `identity_list`. A Business Center query can return other linked identities.
- **Missing page information** never proves that a source does not exist.
- **Private data** such as partner tokens, tracking links and email addresses is left out. Reading sources gives no new access.

### Rule format

- Each clause has one `EVENT` filter with the operator `EQ`. Event names are passed on unchanged, because TikTok's published names and examples differ.
- `parameter_filters` belongs inside `filter_set.filters[0]`. TikTok's written example is malformed, so Adport follows the formal schema.
- Use `values`, not `value`, in a condition. Values are sent unchanged, and Adport does not open the URLs.
- The older lookalike fields `system` and `is_contain_source` are rejected.
- Audience enhancement is always off. TikTok decides whether an event or source is eligible.

### How a change is checked

Adport confirms access to every selected source, within at most 100 pages, and again when you approve. A missing or ineligible source stops the change. The check covers the source's settings, not its event history or people.

Afterwards, Adport reads the audience again and compares owner, name and type. For offline audiences, TikTok documents no type name, so the result has `type_mapping_verified: false`.

| Result | Meaning |
| --- | --- |
| `VERIFIED_NATIVE_ECHO` | TikTok returned a rule or specification that matches yours |
| `UNCONFIRMED_NATIVE_REPRESENTATION` | TikTok returned an old, missing or unknown format |
| `processed: false`, `membership_verified: false` | Accepted, but not checked for people or readiness |

If TikTok's answer contradicts your request, Adport reports an error with the audience ID. A refresh of several lookalikes is not guaranteed to succeed as a whole. Unclear changes are not sent again.

### What was tested

Requests and safety rules were tested with simulated responses. Creating and refreshing audiences on live TikTok accounts, page and value filters, and use in Claude and ChatGPT are not yet verified.

Formats were checked on 2026-11-06 against the [request schema](https://github.com/tiktok/tiktok-business-api-sdk/blob/f809c396520df2d7b201a9ccc5378d822b728ed3/yml_files/dmp_custom_audience_rule_create.yml), the [filter model](https://github.com/tiktok/tiktok-business-api-sdk/blob/f809c396520df2d7b201a9ccc5378d822b728ed3/js_sdk/src/model/DmpcustomAudiencerulecreateRuleSpecInclusionRuleSetFilterSetFilters.js) and the [official SDK](https://github.com/tiktok/tiktok-business-api-sdk/tree/f809c396520df2d7b201a9ccc5378d822b728ed3).

TikTok references: [rule creation](https://business-api.tiktok.com/portal/docs?id=1739940509849601), [lookalike creation](https://business-api.tiktok.com/portal/docs?id=1739940511844353), [refresh](https://business-api.tiktok.com/portal/docs?id=1758616888158209), [identities](https://business-api.tiktok.com/portal/docs?id=1740218420781057), [identity info](https://business-api.tiktok.com/portal/docs?id=1740218453385217), [organic posts](https://business-api.tiktok.com/portal/docs?id=1740218475032577), [live videos](https://business-api.tiktok.com/portal/docs?id=1785238052792321), [apps](https://business-api.tiktok.com/portal/docs?id=1740859313270786), [offline sets](https://business-api.tiktok.com/portal/docs?id=1765596808589313), [stores](https://business-api.tiktok.com/portal/docs?id=1752267762718722), [user info](https://business-api.tiktok.com/portal/docs?id=1739665513181185) and [ad groups](https://business-api.tiktok.com/portal/docs?id=1739314558673922).

<!-- /accordion -->
