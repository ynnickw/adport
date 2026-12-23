# TikTok custom audiences

Turn a customer list into a TikTok audience, then add, remove or replace the people in it.

## Upload customers

Use a normal CSV with emails, phone numbers or advertising IDs. Adport hashes the data and creates the audience with one approval. See [Customer lists](../customer-lists.md) for the steps and the columns.

```prompt
Upload the CSV "customers" from my media library to a new TikTok audience "Customers 2026".
Show me the preview first.
```

TikTok needs at least 1,000 matched people, and up to 48 hours to process the list.

## Upload a file you hashed yourself

Use these tools if your system already creates files in TikTok's own format, or to combine several files in one audience.

1. **Prepare the file.** Normalize and hash the emails, phone numbers or device IDs as described in [File format](#file-format).
2. **Add it to your project.** Upload the CSV to the [media library](../creative-media.md) and keep its `media_id` and SHA-256.
3. **Send it to TikTok.** Preview `tiktok_upload_audience_file` with the file, `expected_sha256` and `calculate_type`. Check the row count and hash type, then approve. Keep the `upload_receipt` from `result.details.upload_receipt`.
4. **Create the audience.** Preview `tiktok_create_customer_audience` with a name and the receipt, then approve.
5. **Wait for TikTok.** Processing can take up to 48 hours. Check the status with `tiktok_get_custom_audience`.

> [!IMPORTANT]
> These tools take only hashes. They reject plain emails, phone numbers and device IDs. Previews never show the identifiers.

## Tools

| Tool | What it does |
| --- | --- |
| `customer_list_upload` | Uploads a normal CSV to a new or existing audience |
| `tiktok_custom_audiences` | Lists audiences, up to 100 IDs or rows at a time |
| `tiktok_get_custom_audience` | Reads one audience with its status, coverage and `snapshot_hash` |
| `tiktok_upload_audience_file` | Sends a hashed file to TikTok. This alone creates no audience |
| `tiktok_create_customer_audience` | Creates an audience from 1 to 49 uploaded files with the same hash type |
| `tiktok_update_customer_audience_users` | Adds, removes or replaces people |
| `tiktok_rename_custom_audience` | Changes the name |
| `tiktok_delete_custom_audiences` | Deletes audiences permanently |

To build an audience from website or video activity instead, see [rule and lookalike audiences](tiktok-audience-authoring.md). For targeting settings you want to use again, see [saved targeting templates](tiktok-campaign-setup.md#saved-targeting-templates).

## File format

Use a UTF-8 file ending in lowercase `.csv`, or `.txt` for a local file. It can have at most 50 MB and 100,000 rows, including a header.

### One identifier per row

Do not add a header. Choose the matching `calculate_type`:

| Identifier | SHA-256 (64 characters) | MD5, older format (32 characters) |
| --- | --- | --- |
| Email | `EMAIL_SHA256` | |
| Phone | `PHONE_SHA256` | |
| Apple device ID | `IDFA_SHA256` | `IDFA_MD5` |
| Google device ID | `GAID_SHA256` | `GAID_MD5` |
| Mixed device IDs | `FIRST_SHA256` | `FIRST_MD5` |

### Several identifiers per row

Set `calculate_type` to `MULTIPLE_TYPES` and use any of these headers: `email_SHA256`, `phone_SHA256`, `MAID_SHA256` and `MAID_MD5`. Each row needs at least one valid hash.

Adport checks the format only. It cannot tell whether you normalized the data correctly, may use it, or will get matches. Follow TikTok's [guide to normalizing identifiers](https://business-api.tiktok.com/portal/docs?id=1850030360880129).

## Change who is in an audience

`tiktok_update_customer_audience_users` needs the current `expected_snapshot_hash`, your upload receipts and one action:

| Action | Result |
| --- | --- |
| `APPEND` | Adds people and keeps the existing ones |
| `REMOVE` | Removes the people in the file. It cannot empty the audience |
| `REPLACE` | Replaces everyone in the audience |

- **Hash type:** the file must use the same type as the audience.
- **Frequency:** TikTok allows 24 member updates in 24 hours and one replacement a day per audience.
- **Minimum size:** an update can fail if fewer than 1,000 matched people remain.
- **Ownership:** only the audience's creator can change it. An audience shared with you is read-only.
- **Status:** the audience must be available, not expiring and without errors.

> [!WARNING]
> Changing or deleting an audience can affect running ad groups and advertisers you share it with. When an audience expires, TikTok can pause campaigns that target nothing else.

## Delete an audience

`tiktok_delete_custom_audiences` needs each audience's current hash and its exact name in `confirm_name`. You also confirm the shared effects and that deletion is permanent. TikTok offers no way to restore an audience.

You can also delete your own expired audiences. Adport does not list the campaigns that use an audience, so check them first.

## Technical details

<!-- accordion -->

### API endpoints

| Tool | Endpoint (v1.3) |
| --- | --- |
| `tiktok_custom_audiences` | `GET /dmp/custom_audience/list/` |
| `tiktok_get_custom_audience` | `GET /dmp/custom_audience/get/` |
| `tiktok_upload_audience_file` | `POST /dmp/custom_audience/file/upload/` |
| `tiktok_create_customer_audience` | `POST /dmp/custom_audience/create/` |
| `tiktok_update_customer_audience_users`, `tiktok_rename_custom_audience` | `POST /dmp/custom_audience/update/` |
| `tiktok_delete_custom_audiences` | `POST /dmp/custom_audience/delete/` |

### Upload receipts

A receipt expires after 24 hours. It is signed, not encrypted, and contains no customer identifiers. It only works for the same advertiser, project media, login and environment (production or sandbox).

Adport rejects receipts that are changed, expired, used twice or of mixed hash types. New credentials can also make old receipts invalid. The 24 hours say nothing about how long TikTok keeps the file.

### File checks

- The file is read and compared with its SHA-256 again when you approve, then sent unchanged with an MD5 `file_signature`.
- Headers for several identifiers must be unique. Upper and lower case do not matter. Uppercase hashes are accepted.
- On the command line, use an absolute `file_path` instead of a `media_id`.
- TikTok accepts larger files. The limit above is Adport's.

### Lists and status values

- A list returns `list`, `page_info` and `next_page`. The default and maximum page size is 100. If page information is missing, the list may be incomplete.
- Values TikTok does not report stay unavailable. Expiry dates are shown as TikTok sends them, without a time zone.
- Adport tells you that TikTok reported an error, but hides its free text because it may contain identifiers.
- Renaming and member updates need `is_valid: true` and `is_expiring: false`.

### Creating and updating

Audience enhancement is always off, so TikTok does not add similar people. The preview shows this. You can set a subtype and a retention period. The requested retention and the expiry TikTok reports are shown separately.

Adport reads the audience again and compares its owner, name, type, hash type and subtype. It cannot read the members back, so **Processing pending** means accepted, not ready. A change can reset the expiry date.

### Deleting several audiences

All audiences are checked before one request is sent. Adport then reads the list again and reports success only if every one is gone. TikTok does not guarantee that a batch succeeds as a whole. Unclear changes are not sent again.

### What was tested

Formats were checked on 2026-11-06 against TikTok's [SDK](https://github.com/tiktok/tiktok-business-api-sdk) and its [upload](https://business-api.tiktok.com/portal/docs?id=1739940567842818), [create](https://business-api.tiktok.com/portal/docs?id=1739940570793985), [update](https://business-api.tiktok.com/portal/docs?id=1739940572667906), [details](https://business-api.tiktok.com/portal/docs?id=1739940507792385) and [deletion](https://business-api.tiktok.com/portal/docs?id=1739940539757569) references. Tests use simulated responses. They do not prove live changes or use in Claude and ChatGPT.

<!-- /accordion -->
