# Pinterest product groups

Choose which catalog items an ad can use by grouping them with filters. A product group does not upload items, publish Pins or start ads.

## Before you start

You need the catalog permission. See [Catalogs and feeds](pinterest-catalogs.md). Permission to manage Pins is not enough.

## Look at groups

| Tool | What it does |
| --- | --- |
| `pinterest_product_groups` | Lists groups in a catalog, optionally for one retail `feed_id` or up to 100 `product_group_ids` |
| `pinterest_get_product_group` | Reads one group and its filters |
| `pinterest_product_group_counts` | Shows how many products it has |
| `pinterest_product_group_products` | Shows the products |

Counts are a snapshot. They do not prove that a product can be used in ads.

## Create or change a group

1. **Look up the filter fields.** `pinterest_product_group_filter_schema` lists the fields and allowed values for your catalog type.
2. **Check the change.** Send it to `pinterest_product_group_context` as an `action`. It returns a `context_hash`.
3. **Preview it** with one of the tools below and the hash as `expected_context_hash`.
4. **Approve it.** If the group, catalog or feed changed in the meantime, Adport rejects the change.

| Tool | What it does | Needs |
| --- | --- | --- |
| `pinterest_create_product_group` | Creates a group | `mode`, `catalog_type`, `name`, `filters` |
| `pinterest_update_product_group` | Changes name, description, filters, `country` or `locale`, where supported | `acknowledge_live_effects: true` |
| `pinterest_delete_product_group` | Permanently deletes a group. The items stay in the catalog | `acknowledge_live_effects: true`, the exact name as `confirm_name`, `confirm_permanent_deletion: true` |

> [!WARNING]
> Changing or deleting a product group can affect ads that use it.

Groups that Pinterest generated for retail and hotel catalogs are read-only. You can only change groups of the type `MERCHANT_CREATED`.

### Feed or catalog

| Mode | Works with |
| --- | --- |
| `FEED` | Retail, for one `feed_id` |
| `CATALOG` | Retail, hotel and Creative Assets. Retail groups can set a `country` and `locale` |

Pinterest limits retail groups on the whole catalog to eligible partners, and restricts access to Creative Assets.

## Write filters

- **`any_of`** matches items that meet at least one condition. **`all_of`** needs every condition. Each condition uses exactly one field.
- **Empty filters** are not allowed for retail. For hotels and Creative Assets they select everything and need `confirm_all_products: true`.
- **Unknown fields** are rejected, not ignored.
- **Prices** use the catalog's own format, not micros.
- **Other groups** can be used as a condition (`PRODUCT_GROUP`) if they are in the same catalog and, for a feed group, the same feed.

| Limit | Value |
| --- | --- |
| Conditions | 32 |
| Values per condition | 100, each up to 1,024 characters |
| Size of all filters | 256 KiB |
| Groups referenced, directly or indirectly | 40, without loops |

## Technical details

<!-- accordion -->

### Action formats

- `{ kind: "create", definition }`
- `{ kind: "update", product_group_id, changes }`
- `{ kind: "delete", product_group_id, confirm_name }`

Set a description to `null` to clear it. The schema has 35 retail, 10 hotel and 16 Creative Assets fields.

### Pages

Lists accept a `page_size` of up to 250. Pass `next_cursor` as `bookmark` with the same selection. A product list has to start again if the group changes. If Pinterest returns no bookmark, Adport does not claim that the list is complete.

### How a change is checked

Every request names the ad account and the catalog, so Adport never falls back to another catalog of your login. After a change, Adport reads the group again and confirms that settings you did not mention are the same.

A deletion only counts when the group is missing from a complete list. Unclear results are never repeated. Pinterest has no lock against changes by others, and correct settings do not prove which items match or whether ads are served.

For Creative Assets, Pinterest does not report whether a group was generated automatically.

### Pinterest endpoints

All calls use `/catalogs/product_groups`, with `/{id}`, `/{id}/product_counts` and `/{id}/products` for one group. They need `catalogs:read` and `catalogs:write`, and always send `ad_account_id`.

### What was tested

Contract, policy and simulated widget tests cover these tools. Successful live changes and tests inside Claude and ChatGPT are still open. The formats were checked on 2026-11-06 against Pinterest's [OpenAPI 5.28.0](https://github.com/pinterest/api-description/blob/51aca009f10a90283ccdf3956d509fc995ebac23/v5/openapi.json). Bulk changes to groups are not available.

<!-- /accordion -->
