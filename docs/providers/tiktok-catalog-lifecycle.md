# TikTok catalogs

Give a project access to a TikTok product catalog, create a new one, move an existing one to a Business Center, or delete it.

## Project-scoped catalog access

TikTok catalogs belong to a Business Center, not to an advertiser. Connecting an advertiser therefore gives your assistant no catalogs. A project owner or admin allows each one:

1. **Open Accounts → TikTok catalog access** and choose the advertiser.
2. **Enter the Business Center ID and catalog ID,** and choose read, or read and write.
3. **Select Review access.** Adport reads that catalog from TikTok.
4. **Select Confirm access.**

Access applies to one project, advertiser, Business Center and catalog. An assistant cannot give itself more access, and there is no option to allow a whole Business Center.

You can revoke access at any time, also after the advertiser was disabled or disconnected. New access needs a connected and enabled advertiser.

## Tools

| Tool | What it does |
| --- | --- |
| `tiktok_catalog_access` | Shows which catalogs the project may use |
| `tiktok_catalog_creation_context` | Shows whether you may create catalogs, and the available countries |
| `tiktok_create_catalog` | Creates an empty catalog |
| `tiktok_catalog_migration_context` | Checks a transfer to a Business Center |
| `tiktok_migrate_catalog` | Transfers an advertiser's catalog to a Business Center |
| `tiktok_delete_catalog` | Deletes a catalog permanently |

To read or rename a catalog and work with its products, see [Browse and import TikTok products](tiktok-catalog-products.md).

## Create a catalog

First, an owner or admin allows it:

1. **Open Accounts → TikTok catalog access** and choose the advertiser.
2. **Choose New catalogs,** enter the Business Center ID and select **Create and manage new catalogs**.
3. **Review and confirm** the access.

This lets the project create catalogs in that Business Center and manage the ones it creates. It gives no access to catalogs that already exist.

Then your assistant creates the catalog:

1. **Read the options** with `tiktok_catalog_creation_context`, using `project_id`, `account_id` and `bc_id`. Keep `expected_creation_access_hash` and `expected_regions_hash`.
2. **Preview** `tiktok_create_catalog` with these values, `name`, `catalog_type`, `catalog_conf` and `acknowledge_new_catalog_management: true`.
3. **Check the type, country and currency,** then approve. They cannot be changed later.
4. **Add products** with the returned catalog ID.

A new catalog is empty. Creating it adds no ads, events or spend.

### Catalog settings

| Field in `catalog_conf` | Use |
| --- | --- |
| `currency` | Required |
| `is_multi_country` | Required for `ECOM`, `HOTEL`, `FLIGHT` and `DESTINATION`. Leave it out for other types |
| `region_code` | Required for a catalog with one country. Leave it out for several countries |
| `channel` | Optional: `PARTNER` or `CLIENT` |
| `additional_config_list` | Only for `MINI_SERIES`: up to 100 more pairs of country and currency |

Types are `ECOM`, `HOTEL`, `FLIGHT`, `DESTINATION`, `ENTERTAINMENT`, `AUTO_VEHICLE`, `AUTO_MODEL`, `MINI_SERIES`, `GENERIC` and `ONLINE_TO_OFFLINE`.

TikTok decides which types you can use. Entertainment, mini-series and some types with several countries need TikTok's permission first.

## Transfer an advertiser-owned catalog

Some catalogs belong to an advertiser instead of a Business Center. A transfer moves the whole catalog, with its products, product sets and video templates.

1. **Allow the transfer.** In **Accounts → TikTok catalog access**, an owner or admin chooses **Transfer a catalog**. They enter the catalog ID and Business Center ID, and confirm that the advertiser owns the catalog.
2. **Check it** with `tiktok_catalog_migration_context`, using `account_id`, the destination `bc_id` and `catalog_id`.
3. **Preview** `tiktok_migrate_catalog` with the same IDs, both returned hashes, `confirm_catalog_id` and the two confirmations below. Then approve it.
4. **Check the catalog** in its new Business Center.
5. **Give the project access** if you want to keep working with it. The transfer does not do that.

The two confirmations are `acknowledge_shared_effects: true` and `acknowledge_source_ownership_not_independently_verified: true`.

> [!WARNING]
> Adport cannot check who owns the catalog before the transfer. If you are not sure, do not confirm it. Others who use the catalog can be affected, and Adport does not undo a transfer.

## Permanent deletion

1. **Read the catalog** with `tiktok_get_catalog` and keep its `configuration_hash`.
2. **Preview** `tiktok_delete_catalog` with the hash as `expected_configuration_hash` and the exact name in `confirm_catalog_name`.
3. **Confirm the effects** with `acknowledge_shared_effects: true` and `acknowledge_delete_products_and_feeds: true`, then approve.

> [!WARNING]
> Deleting a catalog also deletes its products and feeds. Running ads and others who use the catalog can be affected. TikTok offers no way to restore it.

Adport does not list everything that uses the catalog. The project's access setting stays until you revoke it.

## Technical details

<!-- accordion -->

### Access rules

- Only a signed-in owner or admin with `connections:manage` can change access. Assistant tokens and API keys cannot.
- Changes need read and write access to the catalog and an Adport plan that allows changes. An owner on the Reader plan can still set up access.
- Access changes are previewed, recorded in the history and subject to protected accounts.
- If an advertiser is disabled or disconnected, Adport blocks its catalogs. Removing an imported advertiser deletes its catalog access.
- The hosted access table is private. It uses row-level security and gives no rights to `anon` or `authenticated`.

### Revoke creation or transfer access

Permission to create, permission to transfer, and access to a catalog are three separate settings. If you revoke the permission to create, access to catalogs the project already created stays. Revoke that separately.

### Command line

The local owner uses `tiktok_catalog_access_snapshot` and `tiktok_set_catalog_access`. These two tools do not exist in Adport Cloud.

- **For one catalog:** set `catalog_id` and choose read, write or none.
- **To allow creation:** set `resource_kind: "catalog_creation"`, `bc_id` and `mode: "create"`, or `"none"` to revoke. Leave out `catalog_id`.
- **Files:** settings are private files under `ADPORT_HOME/catalog-access/tiktok`, by default in `~/.config/adport`. Symlinks and files copied from another scope are rejected.

### How a new catalog is checked

Adport checks your permission and the available countries again when you approve, and sends one request. It then compares the new catalog's ID, Business Center and settings, and gives the project access to it. TikTok returns `region_code` as `catalog_conf.country`.

These steps can fail separately. If you get an error with a catalog ID, the catalog may exist. Check it and its access before you create another. Access you revoked earlier is never restored this way.

### How a transfer is checked

Adport checks with `bc/get` that your TikTok user is an Admin of the destination, and that the catalog is not already there. TikTok itself checks that the advertiser owns the catalog. An unclear transfer is not sent again or rolled back.

### How a deletion is checked

The name, settings and access are checked again when you approve. Adport reports success only if TikTok confirms the ID and the catalog can no longer be found. The hash covers the catalog's settings, not its products.

### API endpoints

| Tool | Endpoint (v1.3) |
| --- | --- |
| `tiktok_catalog_creation_context` | `GET /catalog/available_country/get/` |
| `tiktok_create_catalog` | `POST /catalog/create/` |
| `tiktok_delete_catalog` | `POST /catalog/delete/` |
| `tiktok_catalog_migration_context` | `GET /bc/get/` |
| `tiktok_migrate_catalog` | `POST /catalog/capitalize/` |

### What was tested

Requests, access rules and the approval screens are tested with simulated responses. Creating, transferring and deleting a catalog on a live account, and use in Claude and ChatGPT, are not yet verified.

Formats were checked on 2026-11-05 for [create](https://business-api.tiktok.com/portal/docs?id=1740306481704961), [delete](https://business-api.tiktok.com/portal/docs?id=1740310064588801), [available regions](https://business-api.tiktok.com/portal/docs?id=1740491257516034) and [reading a catalog](https://business-api.tiktok.com/portal/docs?id=1740315452868610). The [transfer](https://business-api.tiktok.com/portal/docs/migrate-a-catalog-to-a-bc/v1.3) and [Business Center](https://github.com/tiktok/tiktok-business-api-sdk/blob/main/yml_files/bc_get.yml) formats were checked on 2026-11-19.

<!-- /accordion -->
