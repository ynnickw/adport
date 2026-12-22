# Pinterest local inventory

Manage your physical stores in a Pinterest retail catalog, and set the price and availability of each product per store.

## Before you start

You need the catalog permission and a catalog of the type `RETAIL`. See [Catalogs and feeds](pinterest-catalogs.md). Pinterest decides whether your account can use local inventory.

## Manage stores

| Tool | What it does |
| --- | --- |
| `pinterest_local_stores` | Lists stores, or up to 100 `store_ids` |
| `pinterest_local_store_context` | Checks a planned change and returns a hash |
| `pinterest_create_local_stores` | Adds stores with `store_code`, `name` and `country` |
| `pinterest_update_local_stores` | Changes only the settings you supply |
| `pinterest_delete_local_stores` | Permanently deletes stores |

Address, city, region, postal code and coordinates are optional.

1. **Check the change.** Send the `action` and `stores` to `pinterest_local_store_context`.
2. **Preview it** with the matching tool, the same `stores` and the hash as `expected_context_hash`.
3. **Approve it.**

> [!WARNING]
> Store and inventory changes can affect ads that use the catalog. A deleted store cannot be restored.

- **Existing store codes** cannot be overwritten.
- **To change a code,** add `acknowledge_store_code_change: true`. Two stores cannot swap codes. Pinterest does not promise to move the inventory to the new code.
- **To delete a store,** send its `id`, `confirm_store_code`, `confirm_name` and `confirm_permanent_deletion: true`.

## Set prices and availability

An inventory entry is one product in one store. It is identified by `item_id` and `store_code`. Adport also needs the `store_id` to check that the code belongs to your store.

| Field | Value |
| --- | --- |
| `price` | Text, including any currency. Required for `CREATE` and `UPSERT` |
| `availability` | `in stock`, `out of stock` or `preorder`. Required for `CREATE` and `UPSERT` |
| `sale_price` | Optional |
| `ad_link` | Optional |

1. **Read the current entries** with `pinterest_local_inventory`.
2. **Check the change.** Send the `operations` to `pinterest_local_inventory_context`.
3. **Preview it** with one of the tools below, then approve through your assistant.
4. **Check the result** later. See below.

| Tool | What it does |
| --- | --- |
| `pinterest_create_local_inventory` | Adds entries |
| `pinterest_update_local_inventory` | Changes only the fields you supply |
| `pinterest_upsert_local_inventory` | Replaces whole entries, or adds them |
| `pinterest_delete_local_inventory` | Permanently deletes entries |
| `pinterest_apply_local_inventory_batch` | Runs different operations in one batch |

## Check the result

Inventory changes are processed later, so the first answer is **Processing pending**. Keep the `batch_receipt`: both tools need it.

| Tool | What it does |
| --- | --- |
| `pinterest_local_inventory_batch_status` | Shows the status of the batch and of each entry |
| `pinterest_reconcile_local_inventory_batch` | Reads the entries again and compares them with your request |

`COMPLETED` can still include failed or missing entries. After a deletion, a missing entry is not proof that it is gone. None of these results proves that an ad is eligible or published.

## Technical details

<!-- accordion -->

### Confirmations

| Change | Needs |
| --- | --- |
| Every store and inventory change | `acknowledge_catalog_effects: true` and `confirm_publication: true` |
| Inventory `DELETE` | Also `confirm_permanent_deletion: true` |
| Inventory `UPSERT` | Also `acknowledge_replacement: true` |
| `CREATE` or `UPSERT` when the current entry cannot be read | Also `acknowledge_unconfirmed_existing: true` |

`UPDATE` and `DELETE` only work if Adport can read the current entry. `CREATE` refuses an entry that exists, but Adport cannot guarantee that nobody adds it at the same moment.

### Limits

| Limit | Value |
| --- | --- |
| Stores per change | 100, and 2 MiB of data |
| Stores per page | 25 by default, up to 250. Pass `next_cursor` as `bookmark` |
| Stores checked for duplicate codes | 10,000 rows |
| Inventory entries per read or batch | 1,000 different pairs, and 2 MiB per batch |
| Inventory entries per page | 24 by default, up to 100. Pass `next_cursor` as `cursor` |
| Receipt | Valid for 30 days in Adport. Pinterest may keep its data for a shorter time |

Inventory reads take the pairs in `item_filters`. They do not list the whole catalog. A list without a bookmark may be incomplete, so it does not prove that something is missing.

### Building a request

The single tools take `items` without `operation`. Mixed batches take `operations` with the pair, `store_id`, `operation` and, except for `DELETE`, `attributes`. Unlike [catalog items](pinterest-catalog-items.md), inventory has no country or language. Fields cannot be cleared.

### Private links

`ad_link` can be private. Results show only its origin and a fingerprint, and the review widget does not contain the request, so your assistant makes the second call. Store changes can be approved in the widget.

### If the result is unclear

Adport keeps the known IDs and the result of each store, and never repeats a change automatically. A deleted store only counts as gone when it is missing from a complete list. If a check returns HTTP 401 or 403, the result counts as not available.

The receipt survives a normal token renewal, but access to the catalog is checked each time. Pinterest has no lock against changes by others.

### Pinterest endpoints

| Path under `/catalogs/{catalog_id}` | Use |
| --- | --- |
| `/local_stores` | Read and change stores |
| `/local_inventory_items/query` | Read inventory |
| `/local_inventory_items/batch` | Change inventory |
| `/supplemental_items/batch/{batch_id}` | Batch status |

Pinterest's written guide still shows older paths without a catalog. Adport does not use them.

### What was tested

Contract, policy and simulated widget tests cover these tools. Live catalog access and changes, and tests inside Claude and ChatGPT, have not been verified. The formats were checked on 2026-11-06 against Pinterest's [OpenAPI 5.28.0](https://github.com/pinterest/api-description/blob/51aca009f10a90283ccdf3956d509fc995ebac23/v5/openapi.json).

<!-- /accordion -->
