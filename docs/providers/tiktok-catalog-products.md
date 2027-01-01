# Browse and import TikTok products

Look through the products in a TikTok catalog, group them into product sets, and bring in new ones from a file or a feed.

## Before you start

The project needs [access to the catalog](tiktok-catalog-lifecycle.md#project-scoped-catalog-access). Reading needs read access. Every change needs read and write access.

A catalog can be used by several ads and advertisers. That is why changes here ask you to confirm `acknowledge_shared_effects: true`.

## Browse a catalog

| Tool | What it does |
| --- | --- |
| `tiktok_get_catalog` | Reads one catalog with its type, currency and `configuration_hash` |
| `tiktok_catalog_products` | Shows products with image and video previews |
| `tiktok_product_sets` | Lists product sets and their filters |
| `tiktok_product_set_products` | Shows the products in one set |
| `tiktok_catalog_feeds` | Lists feeds with status, schedule and mode |

- **Find a product** with `product_ids`. In e-commerce catalogs, you can also use `sku_ids`.
- **Large catalogs:** pages hold up to 100 products, and TikTok only shows the first 10,000 matches. Use IDs to find others.
- **Product counts** for sets are off by default, because TikTok can time out on large sets. Turn them on with `return_product_count`.
- **Eligible for ads** is TikTok's status for the catalog. It does not prove that every product or setting is ready.

`tiktok_update_catalog` renames a catalog. It needs the current `configuration_hash` and changes nothing else.

## Product sets

A product set is a filter, such as "price above 50". Ads that use the set show the products that match.

| Tool | What it does |
| --- | --- |
| `tiktok_create_product_set` | Creates a set from conditions |
| `tiktok_upload_product_set` | Creates a set from a list of SKUs |
| `tiktok_rename_product_set` | Changes the name only |
| `tiktok_update_product_set_conditions` | Replaces the whole filter and keeps the name |
| `tiktok_delete_product_sets` | Deletes 1 to 10 sets permanently |

> [!WARNING]
> Running ads can use these sets. A new filter can change which products they show. Deleted sets cannot be restored.

To create a set, supply the catalog's `configuration_hash` as `expected_catalog_hash`. To rename a set or replace its filter, supply the set's own `configuration_hash`. Deleting takes `sets` with a `product_set_id` and `expected_configuration_hash` for each.

### Conditions

Use one group, `and` or `or`, with at least one condition.

| Operators | Value |
| --- | --- |
| `EQUAL`, `NOT_EQUAL`, `GT`, `LT`, `GTE`, `LTE` | One value |
| `CONTAIN`, `EXCLUDE` | A list. Matches or excludes any value in it |
| `WILDCARD`, `NOT_WILDCARD` | A text or a list of texts. Checks for part of a text |
| `PREFIX` | A text or a list of texts. Checks the beginning |

Add `I_` to ignore upper and lower case, as in `I_CONTAIN`, `I_EXCLUDE` or `I_PREFIX`. The negative form is `I_NOT_WILDCARD`.

TikTok checks the fields and values when the change is applied. See its [list of operators and fields](https://business-api.tiktok.com/portal/docs?id=1740673108747265).

### CSV product sets

Use this for e-commerce catalogs when you know the exact SKUs.

1. **Prepare the file** from TikTok's [SKU template](https://bytedance.sg.larkoffice.com/sheets/GlkOsKz7RhRhfLtN0gblmYcjgjd). It has one column, `sku_id`, with 1 to 5,000 different SKUs.
2. **Add it to your project** in the [media library](../creative-media.md) and keep the `media_id` and SHA-256.
3. **Preview** `tiktok_upload_product_set` with a new name of at most 28 characters, then approve.

Adport confirms the new set's ID and name. It cannot confirm that TikTok matched every SKU.

## Import products once

`tiktok_import_catalog_file` sends a CSV to an existing feed.

1. **Prepare the file** from TikTok's [feed templates](https://business-api.tiktok.com/portal/docs?id=1740496787164161). It can have up to 50 MiB and 100,000 rows in total.
2. **Add it to your project** in the [media library](../creative-media.md).
3. **Read the current state** with `tiktok_get_catalog` and `tiktok_catalog_feeds`, and keep both hashes.
4. **Preview the import** with the `media_id`, SHA-256, the catalog and feed IDs, the hashes, a mode, `acknowledge_shared_effects: true` and `acknowledge_async_processing: true`. Then approve it.
5. **Follow the job** with `tiktok_catalog_product_log` until it says `SUCCESS` or `FAILED`.

| Mode | Result |
| --- | --- |
| `INCREMENTAL` | Adds and updates products. Products missing from the file stay |
| `OVERWRITE` | Can also remove products that are missing from the file. Needs `acknowledge_overwrite: true` |

`ACCEPTED_FOR_PROCESSING` means that TikTok has the file, not that the products are in. `SUCCESS` can still include errors for single products, so check the counts.

This works in Adport Cloud. A local installation without Adport's private file storage cannot submit an import. To add or edit products without a file, see [TikTok catalog products](tiktok-json-products.md).

## Update products on a schedule

A feed can fetch your product file regularly.

| Tool | What it does |
| --- | --- |
| `tiktok_create_catalog_feed` | Creates a feed, with or without a schedule |
| `tiktok_update_catalog_feed` | Changes the mode, source or schedule |
| `tiktok_set_catalog_feed_schedule_status` | Turns the schedule `ON` or `OFF` |
| `tiktok_delete_catalog_feed` | Deletes the feed |
| `tiktok_catalog_feed_log` | Shows the latest 10 runs, not the full history |

> [!WARNING]
> A schedule can start imports without asking you again. With `OVERWRITE`, products missing from the source can be removed. Creating, updating and switching need `acknowledge_automatic_processing: true`.

- **Source:** in Adport Cloud, a public HTTPS address without a login. The command line also accepts HTTP, FTP and SFTP, and a username and password in their own fields.
- **Interval:** every 1 to 23 hours, 1 to 30 days or 1 to 12 months.
- **Time:** set `timezone` with an IANA name, `hour` and `minute`. Monthly schedules also need `day_of_month`.
- **Several countries:** a `COUNTRY_FEED` needs a catalog with several countries.
- **Turning a schedule off** does not undo earlier imports.

A saved schedule does not prove that TikTok could open the source or import the products. Check the log.

## Technical details

<!-- accordion -->

### Condition limits

| Limit | Value |
| --- | --- |
| Values in all conditions together | 1,024 |
| Characters in one text value | 2,048 |
| Characters in a field name | 128. Dotted paths such as `address.city` work |

Write very large whole numbers as text. Adport rejects numbers it would have to round, and filters that are too large or too deeply nested to check.

### Feed settings

- **Hash:** creating a feed needs `expected_catalog_hash`. Other changes need the feed's hash as `expected_configuration_hash`.
- **Modes:** `INCREMENTAL` or `OVERWRITE`. Updates also allow `SUPPLEMENT`.
- **Schedule:** `schedule_param` replaces the source and schedule as a whole. It uses `interval_type` and `interval_count`. The count defaults to 1, hour and minute to 0.
- **Turning on** needs a source, an interval and a time zone. The new status must differ from the current one. A feed created without a schedule is `OFF`.
- **Names** have up to 256 characters.
- **Passwords:** TikTok does not return them. Supply them again when you replace a schedule. Adport cannot notice if only the password was changed elsewhere.
- **Private data:** results show the source's origin and a fingerprint, never the full address or login.

### Import checks

- The file needs different, nonempty headers and at least one product row. TikTok checks the columns and products later.
- An import does not change the feed's saved mode. Read the feed again before you change its schedule.
- TikTok downloads the file through a temporary private link. If the link expires first, check the final status and start a new import.
- Adport compares the job from the returned `feed_log_id` with the approved catalog, feed and mode. A different or unknown mode is not confirmed.
- `WAITING` and `PROCESSING` are pending. Missing counts stay unavailable. Error groups are limited to 50 per severity, without TikTok's free text.

### SKU files

The file is sent unchanged with an MD5 `file_signature`, so leading zeros stay. The set's name must not exist yet. On the command line, you can use `file_path`.

### Lists and pages

- TikTok returns product sets and feeds without pages. Adport reads up to 5,000 and shows up to 100 per page, with `cursor` and `page_size`. If something changes in between, start at the first page.
- Products use `page` and `page_size`. If page information is missing, the list may be incomplete.
- Descriptions are cut at 300 characters and marked.
- Previews need HTTPS and load only from `p16-sign-sg.tiktokcdn.com` and `v16-tiktokcdn-com.akamaized.net`.

### How changes are checked

Adport compares the hashes again when you approve, sends one request and reads the result. The catalog and set hashes ignore changes that do not matter, such as product counts. Before it reports a deletion, it confirms that the set or feed is gone from the full list.

If a result is unclear or only part of it worked, the error keeps the known IDs. Nothing is sent again. Check the catalog first.

### API endpoints

All paths start with `/open_api/v1.3/catalog/`.

| Tool | Endpoint |
| --- | --- |
| `tiktok_get_catalog`, `tiktok_update_catalog` | `GET get/`, `POST update/` |
| `tiktok_product_sets`, `tiktok_product_set_products` | `GET set/get/`, `GET set/product/get/` |
| `tiktok_create_product_set`, `tiktok_delete_product_sets` | `POST set/create/`, `POST set/delete/` |
| `tiktok_rename_product_set`, `tiktok_update_product_set_conditions` | `POST set/update/` |
| `tiktok_catalog_feeds`, `tiktok_catalog_feed_log` | `GET feed/get/`, `GET feed/log/` |
| `tiktok_create_catalog_feed`, `tiktok_update_catalog_feed`, `tiktok_delete_catalog_feed` | `POST feed/create/`, `POST feed/update/`, `POST feed/delete/` |
| `tiktok_set_catalog_feed_schedule_status` | `POST feed/switch/` |
| `tiktok_import_catalog_file` | `catalog/product/file` |

### What was tested

Requests, rules and widgets are tested with simulated responses. Live changes and imports with TikTok, and use in Claude and ChatGPT, are not yet verified.

Formats were checked on 2026-11-05 against the [official SDK](https://github.com/tiktok/tiktok-business-api-sdk/tree/f809c396520df2d7b201a9ccc5378d822b728ed3) and these references:

- **Catalogs:** [get](https://business-api.tiktok.com/portal/docs?id=1740315452868610), [update](https://business-api.tiktok.com/portal/docs?id=1740306544966657).
- **Product sets:** [get](https://business-api.tiktok.com/portal/docs?id=1740570556295169), [products](https://business-api.tiktok.com/portal/docs?id=1740571478441986), [update](https://business-api.tiktok.com/portal/docs?id=1740572974725122), [create](https://business-api.tiktok.com/portal/docs?id=1740572891104257), [create from CSV](https://business-api.tiktok.com/portal/docs?id=1846770644217858), [delete](https://business-api.tiktok.com/portal/docs?id=1740573143966722).
- **Feeds:** [get](https://business-api.tiktok.com/portal/docs?id=1740665183073281), [create](https://business-api.tiktok.com/portal/docs?id=1740665161957377), [update](https://business-api.tiktok.com/portal/docs?id=1740665197662210), [delete](https://business-api.tiktok.com/portal/docs?id=1740665210863617), [log](https://business-api.tiktok.com/portal/docs?id=1740665225631810), [schedule status](https://business-api.tiktok.com/portal/docs?id=1750349624999937).
- **Products:** [get](https://business-api.tiktok.com/portal/docs?id=1740564136678402), [import status](https://business-api.tiktok.com/portal/docs?id=1740570027173889), [video information](https://business-api.tiktok.com/portal/docs?id=1740050161973250).

<!-- /accordion -->
