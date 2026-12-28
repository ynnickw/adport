# Native API tools

Call parts of an ad platform's API that have no dedicated Adport tool. These tools are for advanced users and only work with the command line and the local server.

## Turn them on

They are off by default. Add `--raw-api-tools`:

```sh
adport --raw-api-tools tools list
adport --raw-api-tools tools run <name> --input '{ ... }'
adport --raw-api-tools mcp
```

The separate `adport-mcp` command accepts the same option. Adport Cloud never offers these tools, not even with the Full profile.

## Tools for each platform

| Platform | API version | Read | Change |
| --- | --- | --- | --- |
| Google Ads | v25 | `google_gaql` | `google_api_create`, `google_api_update`, `google_api_remove` |
| Meta | Marketing API v26.0 | `meta_api_read`, `meta_insights` | `meta_api_create`, `meta_api_update`, `meta_api_delete` |
| TikTok | Business API v1.3 | `tiktok_api_read` | `tiktok_api_create`, `tiktok_api_update`, `tiktok_api_delete` |
| Apple Ads | Ads Platform API v1 | `apple_api_read` | `apple_api_create`, `apple_api_update`, `apple_api_delete` |
| Microsoft | Advertising API v13 | `microsoft_api_read` | `microsoft_api_create`, `microsoft_api_update`, `microsoft_api_delete` |
| Reddit | Ads API v3 | `reddit_api_read`, `reddit_report` | `reddit_api_create`, `reddit_api_update`, `reddit_api_delete` |

`google_gaql`, `meta_insights` and `reddit_report` are normal tools. They do not need the option.

### What they reach

- **Google Ads:** every GAQL resource and field your login can read, and the v25 mutate services.
- **Meta:** the connections of an ad account, and Marketing API objects that belong to it.
- **TikTok:** documented GET endpoints, and changing endpoints whose name ends in the matching action.
- **Apple Ads:** documented queries and entity changes. Most work has [dedicated tools](providers/apple-campaign-setup.md).
- **Microsoft:** query, search, get and reporting operations, and Campaign Management collections.
- **Reddit:** GET and read-only POST endpoints of an account, and v3 resources that belong to it.

## Rules for changes

The input has the shape of the platform's own API, so keep its reference open. Every change still needs a [preview and approval](approving-changes.md) and is recorded.

- **New campaigns, ad groups and ads** are created paused as long as your [policy](write-safety.md#policy) asks for it, which is the default. The preview names every status that Adport sets.
- **Budgets of new items** are checked against your limits and shown in the preview.
- **Budgets of existing items** are rejected here. Use the platform's budget tool, because Adport must read the current value to check your limits.
- **TikTok updates** can reset what you leave out. `adgroup/update` and `ad/update` without `patch_update` replace the whole ad group or ad. The [dedicated tools](providers/tiktok-campaign-setup.md) keep the current settings.
- **Requests that hide their effect** are rejected, because no preview could show which campaigns start or which budgets change. These are Google imports in Microsoft Advertising, automated rules on Meta and TikTok, batches, recommendations and message campaigns on Meta, and campaign copies on TikTok.
- **Ads without a paused state** are rejected while new items must be paused. On TikTok, these are GMV Max campaigns and sessions, Spark Ads created in one step, Smart Creative ads and Reach & Frequency ad groups.
- **Partly refused changes** on Apple Ads and Microsoft are reported as errors. Read the current values before you try again.
- **Deleting** is checked by Adport only, if the platform has no way to test it first.
