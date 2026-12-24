# X Ads audiences

Create customer lists for X Ads, add or remove people and check where an audience is used before you delete it.

## Look at your audiences

| Tool | What it does |
| --- | --- |
| `x_custom_audiences` | Lists audiences you own or that are shared with you |
| `x_get_custom_audience` | Reads one, with its processing status |
| `x_custom_audience_usage` | Shows the campaigns and line items that use it, and who it is shared with |
| `x_custom_audience_permissions` | Shows who it is shared with |

## Upload customers

Use a normal CSV with emails, phone numbers, advertising IDs or X usernames. Adport hashes the data and creates the audience with one approval. See [Customer lists](../customer-lists.md) for the steps and the columns.

```prompt
Upload the CSV "customers" from my media library to a new X audience "Customers 2026".
Show me the preview first.
```

X needs at least 100 matched people, and 6 to 8 hours to process the list.

## Add people you hashed yourself

These tools also take `partner_user_id` and dates for each entry.

1. **Create the audience** with `x_create_custom_audience`. It starts empty.
2. **Prepare the list.** Normalize and hash all identifiers with SHA-256 before you send them. Only `partner_user_id` stays unhashed.
3. **Preview the upload** with `x_update_custom_audience_users`. The preview shows counts and a checksum, not the people.
4. **Approve it,** then wait. X processes lists in cycles of 6 to 8 hours.
5. **Check the audience** with `x_get_custom_audience` before you use it in [targeting](x-campaigns.md#change-targeting).

Use the operation `Update` to add people and `Delete` to remove them. You can set when an entry starts or ends with `effective_at` and `expires_at`, in UTC.

> [!WARNING]
> A list change can affect running ads that use the audience.

An accepted upload is not a finished one. It does not prove who is in the audience or that you can target it yet.

| Limit | Value |
| --- | --- |
| People in one approved request | 2,500 |
| Operation groups in one request | 2,500 |
| Size of one request | 5,000,000 bytes |

## Rename or delete an audience

| Tool | What it does |
| --- | --- |
| `x_update_custom_audience` | Changes the name or description. Fields you leave out stay |
| `x_delete_custom_audience` | Deletes the audience. There is no known way to restore it |

Before you delete, read `x_custom_audience_usage`. Adport refuses to delete an audience that is shared or used by a line item, including an inactive one.

## Not covered

- Flexible audiences, which X documents as a closed beta
- Sharing an audience, or ending the sharing
- Do Not Reach lists

## Technical details

<!-- accordion -->

### Hashes

Edits need the current `configuration_hash`. Deletion also needs the `usage_hash` from `x_custom_audience_usage`. Someone else can still change the audience at the same moment, because X offers no lock.

### Upload format and privacy

Each group contains `params.users` and optional dates. The identifiers do not appear in previews, the audit log or the approval card. In Adport Cloud, the waiting request is stored encrypted.

X returns a success count and a total. Both must match the number of records you sent. Adport does not repeat an upload after an error or a partial result.

### Lists and usage checks

`with_total_count` only works on the first page. If X does not say whether there is another page, Adport reports the list as unconfirmed. A usage check reads up to 25 pages per scan and 5,000 rows, line items or criteria. It must be complete before you can delete.

### Permissions

X decides whether your account may use the audience API. Seeing the tool does not mean that X approved you.

### What was tested

The audience tools are tested with example data. They are not confirmed with a live X account, or in Claude and ChatGPT.

### X references

[Audiences](https://docs.x.com/x-ads-api/audiences/reference) and [X's Python SDK](https://github.com/xdevplatform/twitter-python-ads-sdk/blob/a3dd5819341e77aa469d0b4b3399f0bcd028c80c/twitter_ads/audience.py), checked on 2026-11-05.

<!-- /accordion -->
