# Microsoft Ads offline conversions

Send sales and leads that happened outside your website to Microsoft Advertising, and correct or withdraw them later.

## Send conversions

1. **Read the goal** with `microsoft_get_conversion_goal` and `goal_type: "OfflineConversion"`. Keep its `goal_id` and `snapshot_hash`. For a new goal, wait two hours before the first upload.
2. **Preview the upload.** Call `microsoft_upload_offline_conversions` with the `goal_id`, the hash as `expected_goal_hash`, `acknowledge_measurement_effects: true` and 1 to 1,000 records in `conversions`.
3. **Check the preview:** the goal, the number of records and the value range. Nothing has been sent yet.
4. **Approve it.** Adport sends the batch once.

> [!WARNING]
> Microsoft has no test mode for uploads. An approved batch goes into your real conversion data and can influence reports and bidding.

In Adport Cloud, set **Tool access** to **Full** for these tools.

### Fields for each conversion

| Field | Value |
| --- | --- |
| `conversion_time` | Time in UTC, with seconds. Not older than 90 days and not in the future |
| `microsoft_click_id` | The Microsoft click ID. Required unless you send a hashed contact |
| `hashed_email_address`, `hashed_phone_number` | Contact details, already hashed with SHA-256 |
| `conversion_value`, `conversion_currency_code` | Optional value in whole units of the currency. Without it, the goal's own value is used |
| `external_attribution_credit`, `external_attribution_model` | Optional, only for goals with external attribution. The credit is above 0 and at most 1 |

### Hashed contact details

- **Plain email addresses and phone numbers are rejected.** Clean them up before hashing, and write phone numbers in E.164 format.
- **The goal needs enhanced conversions.** Turn them on first. See [conversion goals](microsoft-conversions.md#enhanced-conversions). An upload does not do this or accept any terms.

## Correct or withdraw conversions

`microsoft_upload_offline_conversion_adjustments` changes conversions you sent before. Uploading the same conversion again with another value does not work: Microsoft keeps the first one.

| `adjustment_type` | What it does |
| --- | --- |
| `Restate` | Replaces the value with `adjustment_value` and `adjustment_currency_code`. This is the new total, not the difference. Zero is allowed |
| `Retract` | Removes the conversion. Value and currency are not allowed |

Put the corrections in `adjustments`. Each one needs the original identifiers and `conversion_time`, and an `adjustment_time` that is not before the conversion and not in the future.

This only works for offline uploads, not for conversions tracked on your website.

## Read the result

| Result | Meaning |
| --- | --- |
| **ACCEPTED** | Microsoft took the record for processing |
| **FAILED** | Microsoft rejected the record. You get its row and an error code |
| **UNKNOWN** | The answer was unclear or the connection failed |

> [!IMPORTANT]
> Accepted does not mean counted. Microsoft still has to match the record to a click, and Adport cannot see the result for a single conversion.

Use the [upload reports](microsoft-conversions.md#check-offline-uploads) to see totals. They can take six hours, and they cannot prove that one conversion was matched.

If rows are unknown, check the batch checksum, the row numbers and the reports before you upload again. Adport never repeats a batch.

### Why an accepted conversion may not count

- It happened before the click, or outside the goal's conversion window. Adport cannot check either.
- The goal is paused. An upload does not activate it.
- The goal is set to `NoValue`. An upload with a value does not change that.

## Technical details

<!-- accordion -->

### What stays unchanged

Uploads do not change the goal, its status or sharing, auto-tagging, budgets or ads. Goals of the account and of the Microsoft customer both work. Adport checks the goal and the auto-tagging setting again at approval, and uses the goal's current name from that check.

An approval is used up before the batch is sent, even if the result is unknown. Batches are not split.

### Duplicates

Within one batch, Adport rejects two records with the same identifiers and conversion time. It also rejects two corrections of the same conversion. It does not compare separate batches, and it cannot tell that two different hashes are the same person.

Times can have up to seven decimal places. `12:00:00.5` and `12:00:00.50` count as equal, and differences of 100ns are kept.

### Rows and errors

Microsoft only lists failed rows, in `PartialErrors`. `Index` is the row number, counted from 0, and one row can have several errors. Adport returns numeric error codes without Microsoft's messages, because these could repeat private data.

- **Mixed batches** return the accepted and failed rows with a warning.
- **If no row is confirmed,** the tool returns an error with the result of each row.
- **All receipts** have `processed: false` and show **Processing pending**.

### Privacy

The preview shows counts, matching types, value ranges and the batch's SHA-256 checksum, but no identifiers. The full records are kept privately until the approval is used or expires. Local files use mode 0600, and expired ones are removed the next time Adport cleans up.

This does not remove data that you already gave to your assistant.

### What was tested

The request format was checked against Microsoft's documentation and with automated tests. Live checks only covered reading goals and creating previews. No conversions were sent to Microsoft, so real processing and matching have not been verified.

Recurring uploads from files are not covered.

### Microsoft references

[REST SDK](https://github.com/BingAds/BingAds-Python-SDK/blob/4b6fb31cedf75f7067bbd4aafb0a07c9a2f7e22a/openapi_client/api/campaign_management_service_api.py), [upload](https://learn.microsoft.com/en-us/advertising/campaign-management-service/applyofflineconversions?view=bingads-13), [conversion fields](https://learn.microsoft.com/en-us/advertising/campaign-management-service/offlineconversion?view=bingads-13), [adjustment fields](https://learn.microsoft.com/en-us/advertising/campaign-management-service/offlineconversionadjustment?view=bingads-13) and [batch errors](https://learn.microsoft.com/en-us/advertising/campaign-management-service/batcherror?view=bingads-13).

<!-- /accordion -->
