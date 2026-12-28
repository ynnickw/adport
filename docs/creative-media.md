# Media library

Keep images, videos and documents in one private library for each project, and use the same file in ads on several platforms. The app calls it the Creative library.

## Project media library

The library belongs to Adport Cloud. You can fill it from the app, from your assistant or from the command line. A file in the library is not an ad and is not sent to any platform until you ask for it.

| | Limit |
| --- | --- |
| File types | Images, video, audio, PDF and CSV |
| File size | 50 MiB. A platform can have a lower limit |
| Files in one batch | 50 |
| CSV | UTF-8, separated by commas or semicolons, 100,000 rows, 256 columns, 256 KiB in a field |

A stored file never changes. To replace it, upload the new version and use its new ID.

## Upload files

<!-- tabs -->

### In the app

1. **Open Creative library** in your project.
2. **Add files.** Choose them, drag them in or paste an image.
3. **Wait for the check.** Each file shows its progress and is ready when Adport has verified it.

### With an assistant

Ask your assistant to show the media library. In clients that show Adport's widgets, use **Upload files** there. You can also drag files in or paste them, then choose **Upload**.

In ChatGPT, you can attach a file and ask for it to be saved:

```prompt
Save the attached image to my Adport media library. Show me the preview first.
```

> [!NOTE]
> Other assistants often cannot pass an attached file on to Adport. Use the widget, the app or the command line in that case.

### Upload from the command line

You need an API key for the project in `ADPORT_API_KEY`.

1. **Preview the upload:**

   ```sh
   adport media upload ./creative.mp4
   ```

2. **Apply it** with the ID from the preview. This sends the file and checks it:

   ```sh
   adport media upload ./creative.mp4 --pending-operation-id <id-from-preview>
   ```

Use `--cloud-url` for your own hosted installation.

<!-- /tabs -->

## Find and organize files

Search by name, or filter by type, tag and platform. Open the three-dot menu of a file to edit its tags and platform labels, open the original or remove it.

A platform label is a note about where you want to use a file. It does not send the file there.

An assistant can do the same for many files at once:

```prompt
Tag every video from this week with "spring-sale" and label them for TikTok. Show me the list before you change anything.
```

## Use a file in an ad

1. **Ask for a plan.** `media_distribution_plan` lists your enabled ad accounts and the right upload tool for each.
2. **Preview the upload** to one platform and account.
3. **Approve it.** The platform receives a copy and processes it.
4. **Create the ad** with the uploaded copy. This is a separate change with its own approval.

Some platforms need more before they accept a file:

| Platform | What it needs |
| --- | --- |
| Spotify, Snapchat | An empty media entry first. Then plan again with its ID and approve the upload |
| LinkedIn | For video, the organization that owns it |
| Apple Ads | A Business Brand |
| Reddit | A profile, and an approved poster image for video |
| X | An authorized author |
| Pinterest | A board. The upload creates an original Pin, so you confirm the content and its visibility |

`media_distributions` shows the last 50 uploads of a file to platforms.

| Status | What it means |
| --- | --- |
| `ACCEPTED` | The platform took the upload. It can still be processing |
| `REFUSED` | The platform refused the upload. Nothing was changed |
| `STARTED`, `UNCONFIRMED` | The outcome is unknown. Check the platform before you upload again |

## Remove a file

Removing a file deletes it from the project, and it cannot be used again. Copies on ad platforms, and the ads that use them, stay as they are.

## Tools

| Tool | What it does |
| --- | --- |
| `media_list` | Lists files. Filters: `query`, `kind`, `tag`, `platform`, `status` |
| `media_get` | Shows one file with its state, checksum and a temporary download link |
| `media_distribution_plan` | Lists the accounts and upload tools for a file |
| `media_distributions` | Shows where a file was sent |
| `media_inspect_file` | Checks a file attached in ChatGPT without storing it |

These change the library after approval:

| Tool | What it does |
| --- | --- |
| `media_import_file` | Saves a file attached in ChatGPT |
| `media_upload` | Uploads a file of up to 1 MiB inside the request |
| `media_prepare_upload`, `media_upload_part`, `media_finalize_upload` | Upload a file of up to 50 MiB |
| `media_update_metadata` | Changes the name, tags or platform labels |
| `media_rename` | Renames a file |
| `media_delete` | Removes a file |

## For developers

### Upload up to 50 MiB

1. **Reserve the upload.** Preview and apply `media_prepare_upload` with the name, MIME type, exact size in bytes and SHA-256.
2. **Send the bytes** with HTTP `PUT` to `result.details.upload_url`, with the returned headers. Do not send your Adport API key to this address.
3. **Finish.** Preview and apply `media_finalize_upload` with the `media_id` and `expected_sha256`. Adport checks the size, type and checksum before the file is ready.

For files up to 1 MiB, `media_upload` does this in one step. It takes `name`, `content_type`, `byte_length`, `sha256` and `data_base64`.

### Send a file to a platform

Pass the ID and checksum to the platform's upload tool:

```json
{
  "account_id": "YOUR_AD_ACCOUNT",
  "media_id": "PROJECT_MEDIA_UUID",
  "expected_sha256": "SHA256_FROM_MEDIA_LIST"
}
```

These tools take a file from the library: `google_upload_image_asset`, `meta_upload_image`, `meta_upload_video`, `microsoft_upload_image`, `tiktok_upload_image`, `tiktok_upload_video`, `spotify_upload_asset`, `snapchat_upload_media`, `reddit_upload_asset` and `apple_upload_asset`. The guides for LinkedIn, Pinterest and X list theirs.

Repeat the same input with `pending_operation_id` to apply it. The bytes are checked both times.

The local server and command line take an absolute `file_path` instead of `media_id`. Adport Cloud cannot read files on your computer and rejects a path.

## Technical details

<!-- accordion -->

### Upload through MCP only

Use this if your agent has the file but cannot send HTTP requests.

1. Follow the `mcp_upload` plan from `media_prepare_upload` and split the file into parts of 1 MiB. Only the last one is shorter.
2. Preview and apply `media_upload_part` for each part, with `media_id`, `expected_sha256`, `part_index` from zero, `part_sha256` and `data_base64`. The order does not matter, and a part cannot be overwritten.
3. Preview and apply `media_finalize_upload`.

The client must be able to put file bytes into a tool call. Many chat clients cannot, so do not assume that a large file arrived. In a test with Claude, a small PDF worked and a 4.9 MB video did not.

### Resume an interrupted upload

Find it with `media_list` and `status: "PROCESSING"` or `"FAILED"`, then read it with `media_get`.

- **Parts:** `received_parts` lists parts sent through MCP. It stays empty for a direct `PUT`.
- **Whole file:** `whole_file.status` is `PRESENT_UNVERIFIED`, `NOT_FOUND` or `UNAVAILABLE`. The last one means that the check failed, not that the file is missing.
- **Expiry:** `upload.expired` shows whether the address still works.

Until the file is `READY`, its checksum is only what the sender declared.

### Change or delete safely

`media_update_metadata` needs the current `expected_version` and SHA-256. Fields you leave out stay, and an empty list clears the labels. `media_rename` and `media_delete` need `expected_name` and `expected_sha256`. A changed file is therefore never edited by mistake.

### Preview links

Links and previews expire after 15 minutes. Call `media_list` again for new ones. PDF files show their first page as an image. HEIC photos have no preview in the library, and only Apple Ads takes them. CSV files download and are not displayed. Lists have 48 files per page in the app.

### Files attached in ChatGPT

`media_inspect_file` and `media_import_file` use [OpenAI's file parameters](https://developers.openai.com/plugins/reference#define-file-inputs). Adport downloads only over HTTPS from `files.oaiusercontent.com` or the signed `chatgpt.com/backend-api/estuary/content` address, sends no credentials and follows no redirects. If the download expired or the checksum changed, inspect the file again.

The complete import from ChatGPT is tested locally, but its live verification is still pending.

### Storage and cleanup

Files are in private storage and cannot be overwritten. Deleted files and uploads that were never finished keep their space for up to three hours after the upload started. An hourly job then clears what is left of them. When a project is deleted, its files are removed after three hours, because an upload address can be valid for two.

### Platform upload records

Records start with the approved upload, so previews and rejected requests do not appear. They hold IDs, status and an error code, without addresses or credentials. Uploads from before this feature are not listed.

### Product sets from CSV

`tiktok_upload_product_set` takes a CSV from the library with the `sku_id` template. See [Browse and import TikTok products](providers/tiktok-catalog-products.md#csv-product-sets).

<!-- /accordion -->
