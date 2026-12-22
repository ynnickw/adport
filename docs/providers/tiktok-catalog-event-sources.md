# TikTok catalog event sources

Link your app or website Pixel to a TikTok catalog, so that TikTok can match events such as purchases to your products.

## Before you start

The project needs [access to the catalog](tiktok-catalog-lifecycle.md#project-scoped-catalog-access). With read access you can look at links and prepare a change, but not apply one.

| Tool | What it does |
| --- | --- |
| `tiktok_catalog_event_sources` | Shows the apps and Pixels linked to the catalog |
| `tiktok_catalog_event_source_apps` | Lists the advertiser's apps |
| `tiktok_pixels` | Lists the advertiser's Pixels |
| `tiktok_catalog_event_source_context` | Checks a change and returns its hashes |
| `tiktok_bind_catalog_event_sources` | Links an app, a Pixel or both |
| `tiktok_unbind_catalog_event_sources` | Removes a link |

> [!WARNING]
> Linking and unlinking can affect product matching, measurement, retargeting and running catalog ads. It installs no tracking, sends no events and changes no status or budget.

## Link an app or Pixel

1. **See what is linked** with `tiktok_catalog_event_sources`, using `project_id`, `account_id`, `bc_id` and `catalog_id`.
2. **Find the source.** Use `tiktok_catalog_event_source_apps` for an app. For a Pixel, use `tiktok_pixels` with `filtering: { "available_for_catalog_only": true }`.
3. **Check the change** with `tiktok_catalog_event_source_context`, the `app_id`, `pixel_code` or both, and `purpose: "bind"`.
4. **Preview** `tiktok_bind_catalog_event_sources` with `expected_catalog_hash`, `expected_bindings_hash` and `expected_sources_hash` from that check. Leave out `purpose`.
5. **Confirm the effects** with `acknowledge_shared_effects: true` and `acknowledge_measurement_effects: true`, then approve.

### Use the right ID

| Source | Use | Not |
| --- | --- | --- |
| App | `app_id` | `app_platform_id` or `tiktok_app_id` |
| Pixel | `pixel_code` | The numeric `pixel_id` |

A catalog can be shared, so a linked source may belong to another advertiser. An app in the list is not guaranteed to be accepted by TikTok for the catalog.

## Remove a link

Follow the same steps with `purpose: "unbind"` and `tiktok_unbind_catalog_event_sources`.

- **Find a Pixel without the filter** `available_for_catalog_only`, because a linked Pixel may no longer be available for new links.
- **Name each source** you want to remove. An empty selection never removes everything.
- **Only linked sources** can be removed, and only new ones can be added. If one item in the request does not fit, Adport rejects the whole request.
- **A check for linking** cannot be used to unlink.

## Technical details

<!-- accordion -->

### Lists

TikTok returns links and apps without pages. Adport reads up to 5,000 and shows up to 100 per page. If the list changes in between, start at the first page. `total_in_response` is the size of TikTok's answer, not of your whole account.

`app_platform_ids` filters apps by their exact platform ID. Tracking URLs, partner tokens, Pixel scripts and event rules are left out of the results.

### How a change is checked

- Adport looks up the app and the Pixel under the selected advertiser, both at the check and when you approve. A shared Pixel works if the advertiser may use it.
- If the catalog, links or source changed since the check, you need a new preview.
- Afterwards, Adport confirms that the selected links changed and all others are still there. TikTok does not guarantee this as one step.
- If the result is unclear, the error keeps the known IDs and nothing is sent again. Look at the current links first.

### API endpoints

| Tool | Endpoint (v1.3) |
| --- | --- |
| `tiktok_catalog_event_sources` | `GET /catalog/eventsource_bind/get/` |
| `tiktok_catalog_event_source_apps` | `GET /app/list/` |
| `tiktok_catalog_event_source_context` | The links, `GET /app/info/` and `GET /pixel/list/` |
| `tiktok_bind_catalog_event_sources` | `POST /catalog/eventsource/bind/` |
| `tiktok_unbind_catalog_event_sources` | `POST /catalog/eventsource/unbind/` |

### What was tested

Formats were checked on 2026-11-05 against TikTok's references for [current links](https://business-api.tiktok.com/portal/docs?id=1740492531343362), [linking](https://business-api.tiktok.com/portal/docs?id=1740492491200513), [unlinking](https://business-api.tiktok.com/portal/docs?id=1740492512449538), the [app list](https://business-api.tiktok.com/portal/docs?id=1740859313270786), [app details](https://business-api.tiktok.com/portal/docs?id=1740859272887297) and [Pixels](https://business-api.tiktok.com/portal/docs?id=1740858697598978).

Tests use simulated responses. Linking on a live account and use in Claude and ChatGPT are not yet verified.

<!-- /accordion -->
