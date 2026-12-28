# Google Ads conversions

Set up the conversion actions Google Ads counts, check which account owns the tracking, and import conversions that happened offline or on your own systems.

## Check your setup

Start with a question. This only reads data:

```prompt
List the conversion actions in my Google Ads account. Show which are primary, what value they use and which account owns the tracking.
```

| Tool | What it does |
| --- | --- |
| `google_conversion_tracking_context` | Shows the account's currency, tracking settings and the account that owns the tracking |
| `google_conversion_actions` | Lists conversion actions with their settings and tag snippets. Removed ones only appear with `include_removed` |
| `google_get_conversion_action` | Reads one action and shows whether you can edit it (`editable`) |

If a manager account owns the tracking, its shared actions are read-only from the client account. To change them, select the manager account. It must be enabled for the project.

## Create or change a conversion action

1. **Read the current state.** Use `google_conversion_tracking_context` before you create an action, or `google_get_conversion_action` before you change one. Both return a `snapshot_hash`.
2. **Preview the change** with that hash. Creating uses `expected_context_hash`, changing uses `expected_action_hash`.
3. **Approve it.** If the settings have changed since you read them, Adport rejects the change. See [Approve changes](../approving-changes.md).

| Tool | What it does |
| --- | --- |
| `google_create_conversion_action` | Creates an action for website conversions (`WEBPAGE`), click imports (`UPLOAD_CLICKS`) or call imports (`UPLOAD_CALLS`). Category and counting mode are required |
| `google_update_conversion_action` | Changes the name, category, counting, primary setting, conversion windows, call duration, default value, currency or attribution |
| `google_set_conversion_action_status` | Enables an action or removes it |
| `google_remove_conversion_action` | Removes an action |

> [!WARNING]
> Changing or removing a conversion action can affect reports and the bidding of every campaign that optimizes for it.

- **New actions are secondary** unless you set `primary_for_goal`. A secondary action can still steer bidding if a [custom conversion goal](google-conversion-goals.md) uses it.
- **Creating an action installs no tag**, sends no conversions and changes no campaign goal.
- **The type and owner** of an action cannot be changed.
- **Conversion values** are whole currency units, so `25` means 25 euros or dollars.

## Import conversions

There are two ways to import. New integrations for click conversions must use Data Manager, because [Google restricts the older upload](https://developers.google.com/google-ads/api/docs/best-practices/quotas#conversion_upload_service) for new users.

| Way | Use it for |
| --- | --- |
| Data Manager | New click imports, and extra events for website actions |
| Google Ads uploads | Existing click integrations, call conversions, and corrections to earlier conversions |

### Turn on Data Manager

Data Manager needs a permission that a normal Google Ads connection does not include. [Customer lists](google-audiences.md) use the same one.

<!-- tabs -->

### Adport Cloud

1. **Open Connections** and choose **Manage** next to Google. You need to be an owner or admin.
2. **Choose Enable conversions and customer lists** and approve the extra permission at Google.
3. **Check the selected accounts** and save. This is a separate step after the sign-in.

### Command line

1. **Enable the Data Manager API** in the Google Cloud project of your OAuth client.
2. **Connect again** with the extra permission:

   ```sh
   adport connect google --data-manager
   ```

Google can ask you to update your app's consent screen or verification for the new permission. See [Google's setup guide](https://developers.google.com/data-manager/api/devguides/quickstart/set-up-access).

<!-- /tabs -->

To check the permission, use `google_data_manager_context`. It answers `GRANTED`, `MISSING` or `UNKNOWN`. It does not prove that the API is enabled or that your events are eligible.

### Send events

1. **Send a batch.** `google_ingest_conversion_events` takes 1 to 2,000 events for one enabled conversion action that belongs to the tracking owner. Supply `conversion_action_id`, `expected_action_hash` and `events`.
2. **Approve the preview.** Google checks the format first. This does not mean that it will match the conversions.
3. **Wait about 30 minutes**, then call `google_conversion_request_status` with the `resource_receipt` you received.

> [!IMPORTANT]
> After approval, the status is `ACCEPTED_FOR_PROCESSING`. The conversions are not processed or matched yet. Only the status check shows the result.

Each event must contain a captured click or session ID, an IP address from the event or landing page, or hashed customer data.

| Action type | Also required |
| --- | --- |
| `UPLOAD_CLICKS` | `event_source` |
| `WEBPAGE` (an extra source for website conversions) | `transaction_id`. If you give a source, it must be `WEB` or `APP` |

### Use the older uploads

Each tool takes 1 to 2,000 records for one enabled action, with its `expected_action_hash`. The selected account must own the conversion tracking.

| Tool | What it imports |
| --- | --- |
| `google_upload_click_conversions` | Conversions with a Google click ID, for integrations Google already allows |
| `google_upload_call_conversions` | Phone calls. Needs the caller's number (E.164), call start, a later conversion time, value and currency |
| `google_upload_conversion_adjustments` | Corrections: `RETRACTION`, `RESTATEMENT` or `ENHANCEMENT` |

- **Identify the original conversion** by its order ID, or by a supported click ID (GCLID) with its date and time.
- **A restatement** sets the new total, not the difference. A later restatement needs a later adjustment time.
- **An enhancement** needs the order ID and takes up to five hashed identifiers. Address details are supported.

## Customer data and consent

Normalize and hash email addresses, phone numbers and other personal details with SHA-256 before you send them. No Adport conversion tool does this for you.

- **Consent:** you must state that the person agreed to the use of their data. Adport never assumes it.
- **Google's terms:** accept the customer data terms in Google Ads first. Adport does not accept them for you.

## Technical details

<!-- accordion -->

### Fields in Data Manager events

- **Times** use RFC3339, with up to nanoseconds.
- **Click IDs:** GCLID, GBRAID and WBRAID.
- **Other fields:** session attributes, device details, value and count, cart items, custom and experimental variables, user properties and first-party identifiers. Cart quantities are positive int64 strings.
- **Identifiers:** send each email, phone or complete address as its own object. They are sent with `encoding: HEX` and need `CONSENT_GRANTED`. Consent on a user replaces the consent of the whole request.
- **Not supported:** GA4 destinations, third-party identifiers, encrypted data, partner links and store sales fields.

A repeated transaction ID can adjust an earlier conversion. Duplicates within one batch are rejected. You cannot choose another destination: the tracking owner and the configured manager account decide it.

### Reading the processing status

Google answers `PROCESSING`, `SUCCESS`, `PARTIAL_SUCCESS` or `FAILED`. If counts are missing or do not match, the result stays unknown.

- **Counts** include successful and failed events, and one event can have several failure reasons. Do not subtract them to get a success count.
- **Warnings** can appear even with `SUCCESS`.
- **The receipt** expires after seven days, or when the Google sign-in changes. It only works for the same account, conversion destination and batch. Google's request ID alone is not enough.

### Fields in the older uploads

- **Click imports** keep every GCLID, GBRAID and WBRAID. They accept order IDs, cart data, external attribution, environment, customer type and hashed email or phone identifiers.
- **Consent** for identifiers must grant `ad_user_data`.
- **External attribution** must match the attribution model of the action.
- **GBRAID or WBRAID alone** is rejected together with customer or cart data that Google would silently drop.
- **Custom conversion variables**, session data and IP addresses are not supported here.

### Results of the older uploads

Uploads use `partialFailure: true`, so some rows can succeed while others fail. An error in the preview check gives no approval. After approval, `result.details` holds a batch hash, Google's job and request IDs if present, and `CONFIRMED`, `FAILED` or `UNKNOWN` for each row.

`CONFIRMED` means Google processed the row. It does not mean attribution or reporting is finished. Mixed results come with warnings. If every row failed or stayed unconfirmed, you get an error.

Adport does not send rows again by itself, for uploads or for events. Check the outcome in Google Ads before you repeat a batch, above all for records without an order ID.

### Where event data is stored

Previews, audit summaries and results leave out event identifiers and the values Google echoes back. The full input is kept with the pending change so that your approval can be compared with it. Access to it is restricted. The approval expires, and cleanup removes expired entries.

### Status limits

A conversion action can be `ENABLED` or removed. Google decides whether a removed action can be enabled again. `HIDDEN` can be read but not set: Google rejected it in a live test with `BLOCKED_VALUE`. The old category `IMPORTED_LEAD` was also rejected for new actions and is not offered. A removal uses Google's remove operation, because Google rejects `REMOVED` as a plain status update.

### Checks and long lists

Google checks each change with `validateOnly: true` in the preview and again at approval. Fields you leave out stay as they are. For the next page of actions, pass `next_cursor` as `after_action_id` with the same account, filters and limit.

Local connections ask for the scope `https://www.googleapis.com/auth/datamanager` only with `--data-manager`. When you connect again, they ask for it again if the stored connection has it. Connections saved with Adport 0.24.0 or older need `--data-manager` once more. To drop the permission, run `adport disconnect google` first. In Adport Cloud, Google must confirm both permissions before the connection is replaced.

### Google references

- **Data Manager:** [offline events](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events), [online events](https://developers.google.com/data-manager/api/devguides/events/google-ads/online/send-events), [`POST /v1/events:ingest`](https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest), [diagnostics](https://developers.google.com/data-manager/api/devguides/diagnostics) and the [v1 contract](https://github.com/googleapis/googleapis/blob/492a18f4cccdac9f4fd7d5f5e5bea3db8b64aec0/google/ads/datamanager/v1/ingestion_service.proto).
- **Google Ads v25:** [conversion upload](https://github.com/googleapis/googleapis/blob/492a18f4cccdac9f4fd7d5f5e5bea3db8b64aec0/google/ads/googleads/v25/services/conversion_upload_service.proto), [adjustments](https://github.com/googleapis/googleapis/blob/492a18f4cccdac9f4fd7d5f5e5bea3db8b64aec0/google/ads/googleads/v25/services/conversion_adjustment_upload_service.proto) and [conversion action](https://github.com/googleapis/googleapis/blob/492a18f4cccdac9f4fd7d5f5e5bea3db8b64aec0/google/ads/googleads/v25/resources/conversion_action.proto).

<!-- /accordion -->
