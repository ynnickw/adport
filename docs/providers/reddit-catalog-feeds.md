# Reddit catalog feeds

Fill a Reddit catalog from a product file on your server and update it on a schedule. You can pause, change or delete a feed.

You need [access to the catalog](reddit-catalogs.md#give-access-to-a-catalog) first. A connected ad account is not enough.

## Set up a feed

1. **Read the catalog** with `reddit_get_catalog` and keep its `configuration_hash`.
2. **Preview the feed.** Call `reddit_create_catalog_feed` with the address of your file as `url`, a `mode` and a `schedule`.
3. **Check the preview.** It leaves out the full address and the login, because they are private.
4. **Approve it.** Reddit then fetches the file. Look for [import problems](reddit-catalog-content.md#find-import-problems) afterwards.

| Field | Value |
| --- | --- |
| `url` | In Adport Cloud, a public HTTPS address without a login or a `?` part. On the command line, HTTPS, FTP or SFTP without a login in the address |
| `mode` | `REPLACE` or `UPDATE` |
| `schedule` | When Reddit fetches the file, or `null` for no repeat |
| `name` | Optional |
| `username`, `password` | Command line only. Optional, up to 100 characters each |

> [!WARNING]
> A feed changes the products that running ads use. Reddit does not say exactly which existing products each mode keeps, so check the import result.

### Keep the file online

The file must stay available for as long as the schedule runs. A private link from the Adport media library is only valid for one hour, so it does not work for a regular feed.

You approve the address, not the content. The file behind it can change between imports.

### Schedule

| Field | Value |
| --- | --- |
| `interval` | `HOURLY`, `DAILY`, `WEEKLY` or `MONTHLY` |
| `interval_count`, `hour`, `minute` | How often and at what time |
| `day_of_week` | Needed for weekly schedules |
| `day_of_month` | Needed for monthly schedules |
| `is_paused` | Whether the schedule is paused |
| Time zone | One of the 596 time zones Reddit supports. There is no default |

## Manage feeds

| Tool | What it does |
| --- | --- |
| `reddit_catalog_feeds` | Lists the feeds of a catalog |
| `reddit_get_catalog_feed` | Reads one feed by its `feed_id` and returns its `configuration_hash` |
| `reddit_update_catalog_feed` | Changes the fields you supply. A new schedule must be complete |
| `reddit_set_catalog_feed_schedule_status` | Pauses or resumes the schedule |
| `reddit_delete_catalog_feed` | Deletes the feed |

- **Pausing** stops the schedule. It does not cancel or undo an import that has already started.
- **Deleting** cannot be undone here. Products that were already imported, and the ads that use them, are not checked. Look at them separately.
- **To remove a login** on the command line, set `username` and `password` to `null`.

## Technical details

<!-- accordion -->

### Fields each change needs

| Tool | Needs |
| --- | --- |
| `reddit_create_catalog_feed` | `expected_catalog_configuration_hash`, `acknowledge_shared_effects: true`, `acknowledge_automatic_processing: true` |
| `reddit_update_catalog_feed` | `expected_configuration_hash`, `acknowledge_shared_effects: true`. For a new address, mode, schedule or login also `acknowledge_automatic_processing: true` |
| `reddit_set_catalog_feed_schedule_status` | `expected_configuration_hash`, `is_paused`, `acknowledge_shared_effects: true`, `acknowledge_automatic_processing: true` |
| `reddit_delete_catalog_feed` | `expected_configuration_hash`, `acknowledge_shared_effects: true`, `acknowledge_delete_feed: true` |

### What you see and what stays private

Adport shows where the file is hosted and a fingerprint of the address. It hides the path, parameters, user name and password, also when a feed's name contains them. Local approval files use mode 0600, and Adport Cloud encrypts pending changes. The audit log only contains redacted summaries.

- **The hash does not cover the login or `next_import_at`.** Adport cannot detect that someone changed only the password.
- **Missing schedules** are shown as unavailable, not as paused.
- **`schedule: null`** means no repeated import. It does not prove that the file was never imported.

### Checks

- **Addresses** with a login, a fragment, spaces or a private or local host are rejected. Adport does not open the file and does not send Reddit credentials to its host.
- **After a change,** Adport reads the settings back. This does not prove that the login works or that the import succeeded.
- **If the current schedule** is missing or not supported, changes that must keep it are refused.
- **Deletion counts as done** when Reddit answers 204 and the feed then returns 404. A permission error does not count.
- **Unclear results** keep the known IDs, and nothing is sent twice.

### Long lists

Reddit returns all feeds at once, and Adport handles up to 5,000. `page_size` is 20 by default and at most 100. If a feed changes while you page through the list, start again.

### Reddit API calls

| Tools | Request |
| --- | --- |
| List or create | `GET` or `POST /product_catalogs/{catalog_id}/product_feeds` |
| Read, change, pause or delete | `GET`, `PATCH` or `DELETE /product_feeds/{feed_id}` |

### What was tested

Automated tests cover these tools. Creating or changing a feed on a live Reddit account has not been verified yet.

### Reddit references

Read on 2026-11-05: [v3 API definition](https://ads-api.reddit.com/api/v3/openapi.json), [create a feed](https://ads-api.reddit.com/docs/v3/api/create-product-feed), [update a feed](https://ads-api.reddit.com/docs/v3/api/update-product-feed) and [catalog requirements](https://business.reddithelp.com/articles/Knowledge/catalog-requirements).

<!-- /accordion -->
