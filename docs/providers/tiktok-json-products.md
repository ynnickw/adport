# TikTok catalog products

Add, edit and remove products in a TikTok catalog directly from your assistant, without preparing a file.

## Before you start

The project needs read and write [access to the catalog](tiktok-catalog-lifecycle.md#project-scoped-catalog-access). To import many products from a CSV instead, see [Import products once](tiktok-catalog-products.md#import-products-once).

| Tool | What it does |
| --- | --- |
| `tiktok_catalog_product_schema` | Shows the fields for the catalog's type |
| `tiktok_catalog_product_context` | Reads the products you name and returns the hashes for a change |
| `tiktok_upsert_catalog_products` | Adds products, or replaces ones with the same ID |
| `tiktok_update_catalog_products` | Changes only the fields you supply |
| `tiktok_delete_catalog_products` | Removes products |
| `tiktok_catalog_product_log` | Shows whether TikTok has finished a job |

> [!WARNING]
> Products can be used in running ads and by other advertisers. Removing or changing them can affect those ads, but does not pause them.

## Add products

1. **See the fields** with `tiktok_catalog_product_schema` and `operation: upload`.
2. **Preview** `tiktok_upsert_catalog_products` with `products`, the `catalog_type` and current hashes for the catalog and feed.
3. **Confirm** `acknowledge_replacement`, `acknowledge_shared_effects` and `acknowledge_async_processing`, all `true`. Then approve.

If a product with the same ID exists, your data can replace it.

## Edit products

1. **See the fields** with `tiktok_catalog_product_schema` and `operation: update`.
2. **Read the products** with `tiktok_catalog_product_context`, using `account_id`, `bc_id`, `catalog_id`, `feed_id` and `product_ids`. Keep `expected_catalog_hash`, `expected_feed_hash` and `products_hash`.
3. **Preview** `tiktok_update_catalog_products` with `updates: [{ product_id, fields }]`, the `catalog_type`, the catalog and feed hashes, and `products_hash` as `expected_products_hash`. Confirm `acknowledge_shared_effects` and `acknowledge_async_processing`.
4. **Compare the old and new values,** then approve.

Fields you leave out are not sent. If a field contains other fields, send it completely, because TikTok decides what happens to the missing parts. A product's external ID cannot be changed.

## Remove products

Read the products first, as in step 2 above. Then preview `tiktok_delete_catalog_products` with `product_ids`, the hashes, `acknowledge_removal: true` and the confirmations for shared effects and processing.

Products in `ENTERTAINMENT` catalogs cannot be removed, because TikTok does not document how.

## Check the result

TikTok processes products after you approve. The result has a `feed_log_id` and `processed: false`.

1. **Follow the job** with `tiktok_catalog_product_log` until it is finished.
2. **Look at the error and warning counts.** A finished job can still contain errors.
3. **Read the products again** to see the new values.

TikTok runs one product job per catalog at a time, so wait before you send the next one. A finished job does not prove that the media passed review or that the product can be used in ads.

## Use images and videos from your library

Upload the file to the [media library](../creative-media.md) and refer to it in `media_assets`. Leave the same field out of the product:

```json
{
  "media_assets": [{
    "product_index": 0,
    "field": "image_url",
    "media_id": "11111111-1111-4111-8111-111111111111",
    "expected_sha256": "<the stored file SHA-256>"
  }]
}
```

| Field | Use |
| --- | --- |
| `product_index` | The position in `products` or `updates`, starting at 0 |
| `field` | `image_url`, `video_url` or `additional_image_urls` |
| `image_index` | Only for additional images: 0, 1, 2 and so on, without gaps |
| `media_id`, `expected_sha256` | The file and its checksum |

- **Images** must be PNG or JPEG and at least 500×500 pixels.
- **One source per field:** a web address or a library file, not both.
- **To change only the media,** use an empty `fields` object in the update.

## Technical details

<!-- accordion -->

### Limits

| Limit | Value |
| --- | --- |
| Products per change | 5,000 and 2 MiB. Use smaller batches if the request is too deeply nested |
| Products per removal request at TikTok | 1,000, or 10,000 for `GENERIC` and `ONLINE_TO_OFFLINE` |
| Values shown in a preview | 20 products and 40 fields. The preview says when it is shortened, but the approval covers everything |

Selected products are read in groups of up to 1,000 IDs, with 100 rows per page.

### Catalog types and fields

The schema covers `ECOM`, `HOTEL`, `FLIGHT`, `DESTINATION`, `ENTERTAINMENT`, `AUTO_VEHICLE`, `AUTO_MODEL`, `MINI_SERIES`, `GENERIC` and `ONLINE_TO_OFFLINE`. `catalog_type` must match the catalog. Unknown fields are rejected.

The schema describes names, types, always required fields and documented lengths. TikTok also checks conditional requirements, ranges, media and eligibility.

### Product IDs

- **Flights** are identified by the pair of origin and destination airports. TikTok creates the `flight_id`, and the pair cannot be edited.
- **Removal** uses the ID list of the catalog type: `sku_ids`, `hotel_ids`, `flight_ids`, `destination_ids`, `vehicle_ids`, `series_ids`, `item_ids` or `listing_ids`.

### How a change is checked

- Every product must be found in the catalog. Otherwise Adport rejects the whole selection. It also rejects a product that reports a different feed. TikTok checks the rest during processing.
- Previews are local (`serverValidated: false`). Catalog, feed and products are compared again when you approve, but TikTok offers no lock against changes made at the same moment.
- Web addresses are shown as an origin and a SHA-256 fingerprint. Because product data can contain private addresses, the widget only shows the review and your assistant applies the change.
- A change is sent once. If the job fails or cannot be confirmed, the error keeps its ID. Check that job before you send another.

### Library files

Adport checks each file at the preview and when you approve. TikTok then gets a temporary private link that is valid for at least ten more minutes. The result lists the files in `source_media_assets`.

An accepted job does not prove that TikTok fetched the file. Whether TikTok fetches it again after the link expires has not been verified live.

### API endpoints

| Tool | Endpoint |
| --- | --- |
| `tiktok_catalog_product_context` | `GET /catalog/product/get/` |
| `tiktok_upsert_catalog_products` | `POST /catalog/product/upload/` |
| `tiktok_update_catalog_products` | `POST /catalog/product/update/` |
| `tiktok_delete_catalog_products` | `POST /catalog/product/delete/` |

TikTok references: [upload](https://business-api.tiktok.com/portal/docs?id=1740497429681153), [update](https://business-api.tiktok.com/portal/docs?id=1740562287852546), [get](https://business-api.tiktok.com/portal/docs?id=1740564136678402), [remove](https://business-api.tiktok.com/portal/docs?id=1740562489236481) and [processing log](https://business-api.tiktok.com/portal/docs?id=1740570027173889).

### What was tested

Formats and widgets are tested with simulated responses. Changes on a live TikTok account and use in Claude and ChatGPT are not yet verified.

<!-- /accordion -->
