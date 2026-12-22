# Pinterest catalogs and feeds

Create a Pinterest catalog, connect a product feed and find out why products were not imported.

## Before you start

Catalogs need their own permission. In Adport Cloud, use **Enable catalogs**. On the command line, run `adport connect pinterest --catalog-management`. See [Extra permissions](pinterest.md#extra-permissions).

Pinterest also decides whether your account can use catalogs and each of these features.

## Set up a catalog and feed

1. **Look for an existing catalog.** `pinterest_catalogs` lists them and returns the `context_hash` you need to create one.
2. **Create the catalog** with `pinterest_create_catalog`. It is empty at first.
3. **Add a feed** with `pinterest_create_feed`. It starts as `INACTIVE`. Confirm that you may access the source.
4. **Activate it** with `pinterest_update_feed`. This needs an extra confirmation, because products can go public.
5. **Check the import** with `pinterest_feed_processing_results`.

> [!WARNING]
> An active feed can create or update product Pins that catalog ads use. Activating it, or changing how an active feed is processed, affects what people see.

## Tools

| Tool | What it does |
| --- | --- |
| `pinterest_catalogs`, `pinterest_get_catalog` | Lists catalogs, or finds one |
| `pinterest_feeds`, `pinterest_get_feed` | Lists feeds, or reads one with its settings |
| `pinterest_feed_processing_results` | Shows the result of each import |
| `pinterest_feed_item_issues` | Shows examples of errors and warnings |

| Tool | What it changes |
| --- | --- |
| `pinterest_create_catalog` | Creates an empty retail, hotel or Creative Assets catalog |
| `pinterest_create_feed` | Adds a feed with its format, schedule and optional login |
| `pinterest_update_feed` | Changes only the settings you supply |
| `pinterest_ingest_feed` | Asks Pinterest to process a feed now. Only for Pinterest partners |
| `pinterest_delete_feed` | Permanently deletes a feed. It cannot be restored |

- **Renaming a feed** does not affect how it is processed.
- **To remove a feed's login,** send `credentials: null`.
- **`PROCESSING`** means Pinterest accepted the request, not that products were imported.

To work with single products, see [Catalog items](pinterest-catalog-items.md). To choose products for ads, see [Product groups](pinterest-product-groups.md). For stores, see [Local inventory](pinterest-local-inventory.md).

## Technical details

<!-- accordion -->

### Limits

- **Finding one catalog or feed** reads at most 10,000 rows. If it is not found within them, Adport does not assume that it does not exist.
- **Item issues** are samples of up to 20 affected items per code. You cannot filter by item number and issue type at the same time.

Every feed call needs both the ad account and the catalog. Long lists continue with a bookmark.

### Feed sources and logins

Results show where a feed comes from and whether it has a login. They hide the full path, query values and passwords. Adport cannot detect a password that was changed elsewhere, and a saved login does not prove that Pinterest can use it. The import results show that.

In Adport Cloud, a pending change is stored encrypted and tied to the project and the approval. Approve source and login changes through your assistant. The review widget only offers its button for a new name.

### Confirmations

New sources and logins need a source-access confirmation. `pinterest_ingest_feed` needs one for the source and one for publication. `pinterest_delete_feed` needs the current state of the feed and a permanent deletion confirmation.

### What was tested

The formats were checked on 2026-11-05 against Pinterest's [OpenAPI 5.28.0](https://github.com/pinterest/api-description/blob/2503147fd9f86f26230891b8534b678c31cc849a/v5/openapi.json). Contract tests do not prove live catalog access or a successful import. These tools provide no catalog reports.

<!-- /accordion -->
