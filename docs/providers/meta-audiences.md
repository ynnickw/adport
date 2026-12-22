# Meta audiences

Create website and lookalike audiences for Facebook and Instagram ads, see where an audience is used, and delete it safely.

## Create an audience

| Audience | Tool | What you need |
| --- | --- | --- |
| Website visitors | `meta_create_website_audience` | A pixel (`pixel_id`), part of the page address (`url_contains`), how long people stay in the audience (`retention_seconds`) and the `prefill` choice |
| Lookalike | `meta_create_lookalike_audience` | A source audience you own, a two-letter `country` such as `DE`, and a `ratio` |
| Customer list | `meta_create_custom_audience` | A `customer_file_source`, which says where the data comes from |

```prompt
Preview a Meta website audience of people who visited a page with "/pricing" in the address in the last 30 days.
```

- **Website audiences** can include people your pixel has already seen. `prefill` decides this. Adport does not install the pixel or send events.
- **Lookalikes** need a source that is large enough and ready. Meta checks this. A missing size does not mean the source is eligible.
- **Customer lists** start empty. Adport creates the list, but does not upload customer records.

A new audience is not attached to any ad set. You add it to the targeting in a separate step.

> [!NOTE]
> Meta can reject customer lists, even empty ones, until you accept its custom audience terms for the ad account (error subcode `1870090`). Accept them at Meta. Adport does not do this for you.

## Find and edit audiences

| Tool | What it does |
| --- | --- |
| `meta_list_custom_audiences` | Lists the audiences of an ad account |
| `meta_get_custom_audience` | Shows one audience with its settings, approximate size and readiness |
| `meta_custom_audience_usage` | Shows which ad sets, saved audiences, lookalikes and other accounts use it |
| `meta_update_custom_audience` | Changes the name or description. An empty description clears it |
| `meta_update_website_audience` | Replaces the rule of a website audience |

> [!WARNING]
> `meta_update_website_audience` replaces the entire rule, including exclusions and other conditions. Running ad sets that use the audience are affected.

You need edit permission for the audience at Meta (`permission_for_actions.can_edit`).

## Delete an audience

1. **Check where it is used** with `meta_custom_audience_usage`.
2. **Remove those uses.** Adport refuses to delete an audience that is used, shared or the source of a lookalike, or if the check could not finish.
3. **Preview and approve** `meta_delete_custom_audience`. Adport checks the usage again first.

The audience and its members are then deleted permanently.

## Not covered

These tools upload no customer records, share no audiences with other accounts and send no events. The website audience tools only support rules on the page address, not on events or engagement.

## Technical details

<!-- accordion -->

### Hashes against outdated changes

| Change | Pass |
| --- | --- |
| Name or description | `snapshot_hash` as `expected_snapshot_hash` |
| New lookalike | The source's `snapshot_hash` as `expected_source_hash` |
| Website rule | `expected_snapshot_hash`, and `context_hash` from the usage check as `expected_context_hash` |
| Deletion | `context_hash` as `expected_context_hash` |

Adport checks them in the preview and at approval. Size and readiness are not part of the hash. Meta offers no lock, so someone else can still change the audience at the same moment.

### Previews

Meta offers no `validate_only` check for audiences. Previews are made by Adport and show `serverValidated: false`. Meta can still reject the change when you approve it. Audiences have no paused state, and these tools do not change budgets. See [Approve changes](../approving-changes.md).

### What the usage check covers

It reads ad sets in every state, including active, paused, archived and deleted ones, plus saved audiences, audience rules, lookalikes and shared accounts. Each list is read up to 5,000 rows or 50 pages. `scan_complete` shows whether everything was read. The check only sees what your ad account can see.

If Meta's answer to a deletion is unclear, Adport says so and does not try again. Check the audience at Meta first.

### Lookalike size and long lists

`ratio` is a fraction. The optional `starting_ratio` must be smaller. Meta receives both as `custom_ratio`. The website rule ignores upper and lower case, and the pixel must belong to the selected ad account.

To read more audiences, pass `next_cursor` as `cursor` with the same account and filters. `truncated` shows that there are more `rows`.

### Meta references

[CustomAudience](https://github.com/facebook/facebook-python-business-sdk/blob/efd8423a2e595ea8d4c04eb824ce113f2f1d68cd/facebook_business/adobjects/customaudience.py), [website rule example](https://github.com/facebook/facebook-python-business-sdk/blob/efd8423a2e595ea8d4c04eb824ce113f2f1d68cd/examples/AdAccountCustomAudiencesPostPlatformWebsiteCustomAudience.py) and [lookalike example](https://github.com/facebook/facebook-python-business-sdk/blob/efd8423a2e595ea8d4c04eb824ce113f2f1d68cd/examples/AdAccountCustomAudiencesPostValueBasedLookalikeCustomAudience.py).

<!-- /accordion -->
