# Meta audiences

Create website and lookalike audiences for Facebook and Instagram ads, upload customer lists, see where an audience is used, and delete it safely.

## Create an audience

| Audience | Tool | What you need |
| --- | --- | --- |
| Website visitors | `meta_create_website_audience` | A pixel (`pixel_id`), part of the page address (`url_contains`), how long people stay in the audience (`retention_seconds`) and the `prefill` choice |
| Lookalike | `meta_create_lookalike_audience` | A source audience you own, a two-letter `country` such as `DE`, and a `ratio` |
| Customer list | `customer_list_upload` | A CSV with your customers. See [Upload customers](#upload-customers) |

```prompt
Preview a Meta website audience of people who visited a page with "/pricing" in the address in the last 30 days.
```

- **Website audiences** can include people your pixel has already seen. `prefill` decides this. Adport does not install the pixel or send events.
- **Lookalikes** need a source that is large enough and ready. Meta checks this. A missing size does not mean the source is eligible.
- **Empty lists:** `meta_create_custom_audience` creates a customer list without people, if you want to fill it later.

A new audience is not attached to any ad set. You add it to the targeting in a separate step.

> [!NOTE]
> Meta can reject customer lists, even empty ones, until you accept its custom audience terms for the ad account (error subcode `1870090`). Accept them at Meta. Adport does not do this for you.

## Upload customers

Show ads to people who already bought from you, leave them out, or build a lookalike from them. Adport reads a normal CSV, hashes the data and sends it to Meta. The steps are the same on every platform. See [Customer lists](../customer-lists.md).

```prompt
Upload the CSV "customers" from my media library to a new Meta audience "Customers 2026".
We collected the data ourselves. Show me the preview first.
```

- **Who collected the data:** Meta asks for this when you create an audience.
- **Best match:** use email and phone. Meta also takes names, addresses, your customer ID and advertising IDs, but a name alone is not enough.
- **Time:** Meta needs up to 24 hours to update the audience.
- **Replacing the whole list:** Meta only does this when it has finished the last update. You can add or remove people before that, but not while a replacement is running.
- **Size:** Meta does not give an exact number for small lists. Adport then shows "1,000 or fewer".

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

You need edit permission for the audience at Meta (`permission_for_actions.can_edit`). The list leaves out audiences that belong to another account and says how many there are.

## Delete an audience

1. **Check where it is used** with `meta_custom_audience_usage`.
2. **Remove those uses.** Adport refuses to delete an audience that is used, shared or the source of a lookalike, or if the check could not finish.
3. **Preview and approve** `meta_delete_custom_audience`. Adport checks the usage again first.

The audience and its members are then deleted permanently.

## Not covered

These tools share no audiences with other accounts. To send sales or leads to Meta, see [Conversions from your server](meta-server-events.md). Customer values and dates of birth are not uploaded. The website audience tools only support rules on the page address, not on events or engagement.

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

### How customer lists are sent

Adport sends 10,000 people at a time. If Meta stops in the middle, you see how many it took. Advertising IDs stay readable, because Meta asks for that. Everything else is hashed. `limited_data_use` turns on Meta's Limited Data Use for people in US states with privacy laws.

### What the usage check covers

It reads active, paused and archived ad sets, plus saved audiences, audience rules, lookalikes and shared accounts. Each list is read up to 5,000 rows or 50 pages. `scan_complete` shows whether everything was read. The check only sees what your ad account can see.

If Meta's answer to a deletion is unclear, Adport says so and does not try again. Check the audience at Meta first.

### Lookalike size and long lists

`ratio` is a fraction. The optional `starting_ratio` must be smaller. Meta receives both as `custom_ratio`. The website rule ignores upper and lower case, and the pixel must belong to the selected ad account.

To read more audiences, pass `next_cursor` as `cursor` with the same account and filters. `truncated` shows that there are more `rows`.

### Meta references

[Customer file custom audiences](https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/guides/custom-audiences), checked on 23 December 2026, [CustomAudience](https://github.com/facebook/facebook-python-business-sdk/blob/efd8423a2e595ea8d4c04eb824ce113f2f1d68cd/facebook_business/adobjects/customaudience.py), [website rule example](https://github.com/facebook/facebook-python-business-sdk/blob/efd8423a2e595ea8d4c04eb824ce113f2f1d68cd/examples/AdAccountCustomAudiencesPostPlatformWebsiteCustomAudience.py) and [lookalike example](https://github.com/facebook/facebook-python-business-sdk/blob/efd8423a2e595ea8d4c04eb824ce113f2f1d68cd/examples/AdAccountCustomAudiencesPostValueBasedLookalikeCustomAudience.py).

<!-- /accordion -->
