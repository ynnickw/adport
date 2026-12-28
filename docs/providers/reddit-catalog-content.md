# Reddit catalog products and sets

Look through the products in a Reddit catalog, add or edit them, group them into sets, and find out why an import failed.

You need [access to the catalog](reddit-catalogs.md#give-access-to-a-catalog) first. A connected ad account is not enough.

## Browse products

| Tool | What it shows |
| --- | --- |
| `reddit_catalog_products` | Products with title, description, price, brand, availability, approval and issues |
| `reddit_catalog_product_sets` | The product sets of a catalog, with readable filters |
| `reddit_get_catalog_product_set` | One set with its `configuration_hash` |
| `reddit_catalog_product_set_products` | The products in one set |

You can filter products by `ids`, `approval_decision` or `search`. Products in a set can also be filtered by `issue_code`.

Previews only show images that Reddit hosts. A missing preview does not prove that the product has no image. Missing values stay unavailable, and a missing count is not zero.

## Add, edit or delete products

1. **Read the products** with `reddit_catalog_product_context` and up to 100 `product_ids`. It tells you which exist and returns a `selection_hash`.
2. **Preview the change** with the hash as `expected_selection_hash` and `acknowledge_shared_effects: true`.
3. **Check the exact products,** then approve.

| Tool | What it does |
| --- | --- |
| `reddit_create_catalog_products` | Adds products that do not exist yet |
| `reddit_update_catalog_products` | Edits existing products. Supply the `id` and the fields to change in `products` |
| `reddit_delete_catalog_products` | Deletes products. Also needs `acknowledge_permanent_deletion: true` |

- **Product IDs** are your own article numbers (SKUs), not Reddit's `reddit.id`.
- **A new product needs** a title, description, price, page address, image address and availability. You cannot clear these later. If Reddit has no value for one of them, send it with your change.
- **Prices** include the currency, such as `19.99 EUR`. Adport does not convert them.
- **Optional fields** include variants, sale prices, more images, app links and custom labels. `null` clears an optional field.

> [!WARNING]
> A catalog feed can overwrite your edits or bring back a product you deleted. Changes can also affect product sets and running ads.

## Group products into sets

A product set selects products with a filter. This one contains Acme products under 20.00:

```json
{"and":[{"brand":{"eq":"Acme"}},{"price":{"lt":"20.00"}}]}
```

1. **Read the catalog** with `reddit_get_catalog` and keep its `configuration_hash`.
2. **Preview the set.** Call `reddit_create_catalog_product_set` with a `name`, the `filter`, the hash as `expected_catalog_configuration_hash` and `acknowledge_shared_effects: true`.
3. **Check the conditions** in the preview, then approve.

| Tool | What it does |
| --- | --- |
| `reddit_update_catalog_product_set` | Changes the name or the filter. Fields you leave out stay |
| `reddit_delete_catalog_product_set` | Deletes the set permanently. The ads that use it are not listed |

Sets are shared. A changed or deleted set can affect the ads that use it.

## Find import problems

| Tool | What it shows |
| --- | --- |
| `reddit_catalog_imports` | Past imports. Filter with `feed_ids` and `statuses` |
| `reddit_catalog_import_issues` | Errors and warnings by field, line and product |
| `reddit_catalog_import_report` | A link to Reddit's full report, valid for a limited time |

If no report is available, that does not mean the import had no errors.

## Technical details

<!-- accordion -->

### Limits

| Item | Limit |
| --- | --- |
| Rows per page (`page_size`) | 20 by default, up to 1,000 |
| Products per change | 100, and 1 MB in total |
| Product ID | 128 characters. Commas, slashes and Unicode are allowed |
| Set filter | 64 KiB, 500 rules, 8 levels deep |
| Search for an import by ID | Ten pages of up to 1,000 imports each. Not found means the request is refused |

Pass `next_cursor` as `cursor` with the same selection to read the next page. `complete` means that Reddit has no more pages for this selection. It is not a frozen copy of the catalog.

### Product edits

Adport combines your changes with all 45 known fields and sends the complete product. If Reddit returns a field Adport does not know, the edit is refused so nothing is lost. Addresses must be HTTP or HTTPS without a login.

Reddit does not guarantee that a batch succeeds as a whole. If someone adds the same product at the same moment, your creation can turn into an edit, and Adport then does not report it as created. For deletions, Reddit answers `DELETED` or `NOT_FOUND` for each product.

If the result is unclear, read each product again before the next change. Adport does not send a batch twice.

### Product sets

- **Edit:** needs `expected_configuration_hash` and `acknowledge_shared_effects: true`.
- **Delete:** also needs the exact name as `confirm_name` and `acknowledge_remove_set: true`. It counts as done when Reddit answers 204 and the set then returns 404. A permission error does not count.
- **The hash** ignores spaces and the order of fields in the filter, but not the order of rules. Counts are not part of it.

### Import checks

Imports have IDs that are valid across Reddit, so Adport first checks that an import belongs to your catalog. Text that looks like a password is hidden in issues. Adport does not download the report itself.

### Reddit API calls

| Tools | Request |
| --- | --- |
| Browse products, product context | `GET /product_catalogs/{catalog_id}/products` |
| Create or edit products | `POST /product_catalogs/{catalog_id}/products/batch_upsert` |
| Delete products | `POST /product_catalogs/{catalog_id}/products/batch_delete` |
| List or create sets | `GET` or `POST /product_catalogs/{catalog_id}/product_sets` |
| Read, edit or delete a set | `GET`, `PATCH` or `DELETE /product_sets/{product_set_id}` |
| Products in a set | `GET /product_sets/{product_set_id}/products` |
| Imports | `GET /product_catalogs/{catalog_id}/catalog_imports` |
| Issues and report | `GET /catalog_imports/{import_id}/issues` and `GET /catalog_imports/{import_id}/report` |

### What was tested

Automated tests cover these tools. Changing products or sets on a live Reddit account has not been verified yet.

### Reddit references

Read on 2026-11-06: [v3 API definition](https://ads-api.reddit.com/api/v3/openapi.json), [product catalogs](https://ads-api.reddit.com/docs/v3/guides/programs/product-catalogs), [filters](https://ads-api.reddit.com/docs/v3/guides/programs/product-catalogs/filter-products) and [catalog requirements](https://business.reddithelp.com/articles/Knowledge/catalog-requirements).

<!-- /accordion -->
