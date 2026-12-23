# Reddit Ads audiences and measurement

Build customer lists and retargeting audiences, save targeting for reuse, send conversion events and read detailed reports.

## Custom audiences

| Tool | What it does |
| --- | --- |
| `reddit_audiences`, `reddit_get_audience` | Shows audiences with owner, size and whether they are ready |
| `customer_list_upload` | Uploads a normal CSV to a new or existing customer list |
| `reddit_create_customer_audience` | Creates an empty customer list |
| `reddit_create_pixel_audience` | Creates retargeting from a Pixel |
| `reddit_create_engagement_audience` | Creates retargeting from people who engaged with your campaigns |
| `reddit_update_audience_users` | Adds or removes people you hashed yourself |
| `reddit_delete_audience` | Deletes an audience permanently |

The Pixel must be available to your account, and the campaigns must belong to it. You can see lookalike audiences, but Reddit offers no documented way to create them here. Audiences cannot be renamed.

> [!WARNING]
> Deleting an audience cannot be undone and can stop ads that use it from reaching people.

### Fill a customer list

Use a normal CSV with emails or advertising IDs. Adport hashes the data and creates the audience with one approval. See [Customer lists](../customer-lists.md) for the steps. Reddit needs at least 1,000 matched people before it shows ads to a list.

```prompt
Upload the CSV "customers" from my media library to a new Reddit audience "Customers 2026".
Show me the preview first.
```

If your system already hashes the data by Reddit's rules, you can send the rows directly:

1. **Hash the data** with SHA-256, in lowercase. This tool does not accept plain email addresses or device IDs.
2. **Name the columns:** `EMAIL_SHA256`, `MAID_SHA256` or both, in the same order as your data.
3. **Preview and approve** `reddit_update_audience_users` with up to 2,500 different rows.

The preview shows only the number of rows and a checksum. You can only edit lists that your account owns and manages itself, not shared lists or lists from another provider.

## Saved audiences

A saved audience is a set of targeting you can use in several ad groups.

| Tool | What it does |
| --- | --- |
| `reddit_saved_audiences`, `reddit_get_saved_audience` | Shows saved audiences and how many active ad groups use them |
| `reddit_create_saved_audience` | Creates one. Targeting expansion is off unless you turn it on |
| `reddit_update_saved_audience` | Changes the targeting you supply and keeps the rest |
| `reddit_delete_saved_audience` | Marks it as deleted |

A change affects every ad group that uses the saved audience. The preview shows how many are active.

## Pixels

`reddit_pixels` lists the Pixels your account can use. `reddit_pixel_last_fired` shows when a Pixel last recorded something. Reddit has no public way to create or rename a Pixel here, so use its Events Manager.

## Send conversion events

`reddit_send_conversion_events` sends up to 1,000 events to a Pixel. It needs an extra permission, `adsconversions`, that Adport does not ask for by default.

<!-- tabs -->

### Adport Cloud

Open **Accounts → Ad platforms** and choose **Enable conversion events** in the Reddit row. Then approve the permission at Reddit.

### Command line

```sh
adport connect reddit --conversions
```

<!-- /tabs -->

1. **Try it in `TEST` mode first.** You need a `test_id` from Reddit's Events Manager.
2. **Switch to `LIVE`** only for real conversions.

> [!WARNING]
> `LIVE` events go into your real measurement and can affect attribution and how Reddit optimizes your ads. Use `TEST` for made-up events.

| Field | Rule |
| --- | --- |
| Time | In Unix milliseconds. Not more than seven days ago |
| Event type | Reddit's own names, in capital letters |
| Value | In whole units of the currency, not micros |
| `metadata.conversion_id` | Required. The same ID stops an event from being counted twice |
| Customer data | Already hashed, following [Reddit's rules for match keys](https://business.reddithelp.com/articles/Knowledge/about-match-keys) |

If Reddit accepts an event, that does not prove that it was processed or matched to an ad.

## Detailed reports

`reddit_report` returns Reddit's own report fields. Use it for a question that a normal report does not answer.

| Value | Unit |
| --- | --- |
| Spend, bids, budgets, CPC, CPM | Micros. One million is one unit of the currency |
| Fields such as `CONVERSION*TOTAL_VALUE` | Cents |

Missing conversions stay unavailable. Adport only calculates a ratio if all its values are there, and it says when a report is cut off.

## Technical details

<!-- accordion -->

### Customer data and privacy

Previews and the audit log contain counts and a checksum, not identifiers. The rows are kept privately until the approval is used or expires. Previews of conversion events leave out page addresses, match keys and event IDs. Adport does not send events again on its own.

### Conversion permission

The ordinary permissions `adsread` and `adsedit` are not enough. In Adport Cloud, the extra permission applies to one sign-in only and is refused if Reddit does not confirm it. Adport does not create a conversion token.

### Saved audiences

If a saved audience has targeting that Adport does not know, the update is refused. Custom audiences used in it are checked first. Deleting sets `status: DELETED`.

### Report pages

Every page repeats the original request and stays tied to the selected account.

### What was tested

Automated tests cover these tools. Reading reports has worked on a real account. The tools for audiences and conversions still need a live check. No customer list and no made-up `LIVE` conversion was uploaded for testing.

Data deletion jobs are not covered. Products are managed in [Reddit catalogs](reddit-catalogs.md).

### Reddit references

[v3 API definition](https://ads-api.reddit.com/api/v3/openapi.json), read on 2026-11-03, [conversions API](https://ads-api.reddit.com/docs/v3/guides/programs/capi/direct-integration) and [match keys](https://business.reddithelp.com/articles/Knowledge/about-match-keys).

<!-- /accordion -->
