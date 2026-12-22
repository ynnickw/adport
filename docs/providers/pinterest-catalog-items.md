# Pinterest catalog items

Add, edit, replace or delete single items in a retail, hotel or Creative Assets catalog, and check what Pinterest did with them.

## Before you start

You need the catalog permission. See [Catalogs and feeds](pinterest-catalogs.md). Every call needs the ad account, the catalog, a `country` and a `language`.

## Look up items

`pinterest_catalog_items` reads up to 1,000 `item_ids` that you name. It does not list the whole catalog. You see 24 items per page unless you set `limit`, up to 100. Pass `next_cursor` as `cursor` for the next page.

If an item is missing or shows an error, that does not prove it is not in the catalog.

## Change items

1. **See which fields exist.** `pinterest_catalog_item_schema` lists them for the catalog type and the operation.
2. **Check the change.** Send the items to `pinterest_catalog_item_context`. It returns a `context_hash`.
3. **Preview it** with one of the tools below and the hash as `expected_context_hash`.
4. **Approve it** through your assistant.
5. **Check the result.** Keep the `batch_receipt` and see [Check the result](#check-the-result).

| Tool | What it does |
| --- | --- |
| `pinterest_create_catalog_items` | Adds items. An existing item is not overwritten |
| `pinterest_update_catalog_items` | Changes only the fields you supply |
| `pinterest_upsert_catalog_items` | Replaces the whole item, or adds it |
| `pinterest_delete_catalog_items` | Deletes items across all data sources |
| `pinterest_apply_catalog_items_batch` | Runs different operations in one batch |
| `pinterest_update_catalog_item_copy` | Changes the title or name, or the description |

> [!WARNING]
> Item changes can publish product Pins and affect ads and product groups. Deleting an item is permanent.

To change only the text, open an item's menu in the preview and choose **Edit copy**. Hotels use `name`. Retail and Creative Assets use `title`.

### Confirmations

| Operation | Needs |
| --- | --- |
| All | `confirm_publication: true` and `acknowledge_catalog_effects: true` |
| `DELETE` | Also `confirm_permanent_deletion: true` |
| `UPSERT` | Also `acknowledge_replacement: true`. If the current item cannot be read, also `acknowledge_unconfirmed_existing: true` |

`UPDATE` and `DELETE` only work if Adport can read the current item.

## Use images and videos from your library

1. **Upload the file** to the [media library](../creative-media.md).
2. **Reference it** in `media_assets` with its `media_id`, `expected_sha256`, the `item_index` and the `field`. For a list of images, add the `image_index`.

This works for main media, additional retail images, hotel `main_image.link` and supported retail ad images and videos. A field that already has a link in your request is not overwritten.

> [!NOTE]
> Pinterest fetches the file through a private link that lasts one hour in Adport Cloud. Pinterest may fetch it later than that, so check for item errors. The link is not permanent hosting.

## Check the result

Changes are processed later, so the first answer is **Processing pending**. Keep the `batch_receipt`: both tools need it.

| Tool | What it does |
| --- | --- |
| `pinterest_catalog_item_batch_status` | Shows the status of the batch and of each item |
| `pinterest_reconcile_catalog_item_batch` | Reads the items again and compares them with your request |

- **`COMPLETED`** can still include failed or missing items.
- **After a deletion,** an item that cannot be read is not proof that it is gone.
- **Correct settings** do not prove that the Pin or ad is ready.

## Technical details

<!-- accordion -->

### Limits

| Limit | Value |
| --- | --- |
| Items per batch | 1,000 different items, 2 MiB of data. Use fewer if the receipt gets too large |
| Retail fields | 108 for `CREATE` and `UPSERT`, 103 for `UPDATE` |
| Hotel fields | 20 for `CREATE` and `UPSERT`, 17 for `UPDATE` |
| Creative Assets fields | 15 for `CREATE` and `UPSERT`, 12 for `UPDATE` |
| Receipt | Valid for 30 days in Adport. Pinterest may keep its data for a shorter time |

### Building a request

- **Mixed batches** take `operations` with `source_id`, `operation` and `attributes`. `DELETE` has no `attributes`. The single tools take `items` without `operation`.
- **Unknown fields** are rejected, and Adport adds no default values. Pinterest decides which fields a merchant must fill.
- **To clear a retail field,** use `clear_fields` with `UPDATE`. A field cannot be set and cleared in one request, and everything you set must also be in Pinterest's list of clearable fields. Hotels and Creative Assets have no such option.
- **Main media fields** have different names for `CREATE` and `UPDATE`. Follow the schema.
- **`last_updated_time`** for `DELETE` is only for retail.

### Safety and privacy

The hash covers the exact request, the catalog and its owner, the market, the items and the files. Adport checks all of it again when you approve. Files are compared by checksum.

Source links can be private. Results show only their origin and a fingerprint, and the review widget does not contain the request. That is why your assistant makes the second call. Text edits keep the approval button in the widget.

The preview gives Pinterest no link to your file. The link is created on approval, and the batch needs more than ten minutes of its lifetime left.

### If the result is unclear

A failed or unclear batch is never sent again automatically. Adport keeps the batch ID. If a check returns HTTP 401 or 403, the result counts as not available. The receipt survives a normal token renewal, but access to the catalog is checked each time. Pinterest has no lock against changes by others.

### Pinterest endpoints

Items are read with `POST /catalogs/items` and changed with `POST /catalogs/items/batch`. Status comes from `GET /catalogs/items/batch/{batch_id}`. Adport always names the catalog, because Pinterest would otherwise use your oldest one.

### Not included

Pinterest's older `DELETE_DISCONTINUED` operation and bulk product group methods are not available.

### What was tested

The formats were checked on 2026-11-06 against Pinterest's [OpenAPI 5.28.0](https://github.com/pinterest/api-description/blob/51aca009f10a90283ccdf3956d509fc995ebac23/v5/openapi.json) and [batch guide](https://developers.pinterest.com/docs/work-with-catalogs/modify-items-in-batch/). Live catalog permissions and changes, and tests inside Claude and ChatGPT, are still open. The existing contract and simulated tests do not prove them.

<!-- /accordion -->
