# Reddit catalogs

Create a product catalog in your Reddit Business, connect it to Pixels, and decide which catalogs your assistant may use.

## Give access to a catalog

Connecting an ad account does not open the catalogs of your Reddit Business. A project owner or admin gives access to each one. In Adport Cloud, also set **Tool access** to **Full**, because most catalog tools are not in the standard set.

1. **Find the Business ID** with `reddit_account_context`.
2. **Open Accounts → Reddit catalog access** and choose the ad account, the Business and the catalog.
3. **Choose Read or Read and write,** then review and confirm.

To let your assistant create catalogs, choose the ad account and Business, **New catalogs** and then **Create and manage new catalogs**. This covers only catalogs that Adport creates from then on, not your existing ones.

- **An assistant cannot give itself access.** Only a signed-in owner or admin can.
- **Reddit decides too.** Your Reddit login needs its own access to the Business and catalog.
- **To take access away,** use the same page. This also works after you disconnect the ad account. If you stop the creation of new catalogs, access to existing ones stays.

## See your catalogs

| Tool | What it shows |
| --- | --- |
| `reddit_account_context` | The ad account's basic details and its Business ID |
| `reddit_catalog_access` | The catalogs this project may use. Reddit's other catalogs are not listed |
| `reddit_get_catalog` | One catalog with its settings and a `configuration_hash` |

## Create a catalog

1. **Read the requirements.** Call `reddit_catalog_creation_context` with the `business_id` and, if you want, the Pixel IDs as `event_sources`. It returns two hashes.
2. **Preview the catalog.** Call `reddit_create_catalog` with the hashes as `expected_creation_access_hash` and `expected_event_sources_hash`, the same Pixels, a `name`, `default_currency`, `default_language` and `acknowledge_new_catalog_management: true`.
3. **Approve it.** The new catalog is empty. Add [products](reddit-catalog-content.md) or a [feed](reddit-catalog-feeds.md) next.

| Setting | Values |
| --- | --- |
| Language | `en`, `de`, `es`, `fr`, `it`, `pt` |
| Currency | `USD`, `GBP`, `CAD`, `EUR`, `AUD`, `JPY`, `CHF`, `NZD`, `SEK`, `NOK`, `BRL` |

You cannot change the language or currency later with these tools.

## Change a catalog

| Tool | What it does |
| --- | --- |
| `reddit_rename_catalog` | Changes the name only |
| `reddit_catalog_event_source_context` | Checks the Pixels you want to connect and returns the hashes for the next tool |
| `reddit_set_catalog_event_sources` | Replaces all connected Pixels |

> [!WARNING]
> A catalog is shared. Changing its Pixels affects how products are matched and can affect existing ads. An empty list removes every Pixel.

Always pass the full list of Pixels you want to keep, up to 100.

## Delete a catalog

1. **Read the catalog** with `reddit_get_catalog` and keep its `configuration_hash`.
2. **Check what uses it.** Adport does not list the products and ads that depend on the catalog.
3. **Preview and approve** `reddit_delete_catalog`. You must repeat the exact name as `confirm_catalog_name`.

> [!CAUTION]
> Deleting a catalog also deletes its contents. The project's access setting stays and can be removed separately.

## Technical details

<!-- accordion -->

### Fields each change needs

| Tool | Needs |
| --- | --- |
| `reddit_rename_catalog` | `expected_configuration_hash`, `name`, `acknowledge_shared_effects: true` |
| `reddit_set_catalog_event_sources` | `expected_configuration_hash`, `expected_event_sources_hash`, the full `event_sources`, `acknowledge_shared_effects: true`, `acknowledge_measurement_effects: true` |
| `reddit_delete_catalog` | `expected_configuration_hash`, `confirm_catalog_name`, `acknowledge_shared_effects: true`, `acknowledge_delete_contents: true` |

The hash leaves out product counts and dates that change on their own.

### Access without the dashboard

On your own machine, use `reddit_catalog_access_snapshot` and then `reddit_set_catalog_access`.

| Access | Fields |
| --- | --- |
| Existing catalog | `business_id`, `catalog_id`, and mode `read`, `write` or `none` |
| Creating catalogs | `business_id`, `resource_kind: "catalog_creation"`, no `catalog_id`, and mode `create` or `none` |

Business IDs are UUIDs. In Adport Cloud, changing access requires the `connections:manage` right and a signed-in person. MCP and API tokens cannot do it.

### After a catalog is created

Adport reads the new catalog back and then gives your project access to it. These are two steps. If the second one fails, Reddit already has the catalog. Look for the reported ID before you create another one. If an owner has removed access in the meantime, that decision stays.

### Limits and checks

- **Pixels:** Adport looks through up to 5,000 Pixels of the account. A Pixel ID has at most 50 characters.
- **Missing values** from Reddit stay unavailable. If the list of Pixels is missing, edits that must keep it are refused.
- **Deletion counts as done** when Reddit answers 204 and the catalog then returns 404. A permission error does not count.
- **Unclear results** keep the known IDs, and nothing is sent twice.

### Reddit API calls

| Tool | Request |
| --- | --- |
| `reddit_account_context` | `GET /ad_accounts/{account_id}` |
| `reddit_get_catalog` | `GET /product_catalogs/{catalog_id}` |
| `reddit_catalog_creation_context` | `GET /businesses/{business_id}` |
| `reddit_create_catalog` | `POST /businesses/{business_id}/product_catalogs` |
| `reddit_rename_catalog`, `reddit_set_catalog_event_sources` | `PATCH /product_catalogs/{catalog_id}` |
| `reddit_delete_catalog` | `DELETE /product_catalogs/{catalog_id}` |
| Pixel checks | `GET /ad_accounts/{account_id}/pixels` |

### What was tested

Automated tests cover these tools and the access page. Creating, changing and deleting a catalog on a live Reddit account has not been verified yet.

Source: [Reddit v3 API definition](https://ads-api.reddit.com/api/v3/openapi.json), read on 2026-11-05.

<!-- /accordion -->
