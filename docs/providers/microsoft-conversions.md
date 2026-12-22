# Microsoft Ads conversion goals

Create and edit the conversion goals Microsoft Advertising counts, set up tracking tags and check whether your offline uploads worked.

## See your goals

| Tool | What it shows |
| --- | --- |
| `microsoft_conversion_goals` | All goals with their settings and tracking status |
| `microsoft_get_conversion_goal` | One goal, with a `snapshot_hash` for edits |
| `microsoft_linked_uet_tags` | The tracking tags your account's goals use, with their code |

## Create a goal

1. **Read your goals.** You need the current auto-tagging setting as `expected_auto_tagging_enabled`.
2. **Choose the type:** `Url` for a page visit, `Event` for an action on the page, or `OfflineConversion` for sales outside the website.
3. **Preview and approve** `microsoft_create_conversion_goal` with your settings in `goal`.

`Url` and `Event` goals need a tracking tag that your account can already use. New goals start paused and are left out of bidding, unless you choose otherwise. Creating a goal does not install tracking or send conversions.

> [!WARNING]
> Every time a goal is added or edited, even a paused one, Microsoft turns on click ID auto-tagging (`MSCLKIDAutoTaggingEnabled`) for the whole account. The preview shows the setting before and after.

## Edit a goal

`microsoft_update_conversion_goal` needs the current `expected_snapshot_hash`. Settings you leave out stay as they are.

- **Event conditions:** if you supply `event_conditions`, they replace all existing conditions.
- **Goals shared by several accounts** can be visible here, but cannot be changed, because the change would affect the other accounts.
- **Goals cannot be deleted.** Pause a goal you no longer need to stop its tracking.
- **Effect on ads:** a change can affect your reports and automated bidding.

### Enhanced conversions

Set `enhanced_conversions_enabled` when you create or edit a goal that receives hashed email addresses or phone numbers.

Microsoft only accepts `true` after you have turned on enhanced conversions for at least one goal in its web interface. That step also records your agreement to the customer data terms.

## Tracking tags

`microsoft_create_uet_tag` creates a new UET tag, Microsoft's tracking code for your website. Pass the `native_customer_id` from `microsoft_linked_uet_tags` as `expected_customer_id`.

The tag is not installed. Add its code to your website yourself. Tags cannot be paused, and these tools do not edit, share or delete existing tags.

The list only shows tags that your goals use. If it is empty, your Microsoft customer account may still have other tags.

## Check offline uploads

| Tool | What it shows |
| --- | --- |
| `microsoft_offline_conversion_reports` | Successful and failed uploads per day, for up to seven days |
| `microsoft_offline_conversion_goal_report` | How uploaded conversions were matched, for up to 20 goals |

Missing results do not mean zero conversions. To send or correct conversions, see [offline conversions](microsoft-offline-conversions.md).

## Technical details

<!-- accordion -->

### Goals

- **Account or customer:** `auto_tagging_scope: "Account"` describes the auto-tagging setting. A goal's own `Scope` is separate. New goals always belong to the account.
- **InStoreTransaction goals** are a Microsoft pilot and are left out by default. If you ask for them without access, Microsoft can reject the whole request.
- **Event goals:** Microsoft deletes action, category, label and value conditions that a request leaves out. Adport sends the existing ones again when you only edit other settings.
- **The hash leaves out `TrackingStatus`,** so a tag that starts recording does not block your edit.
- **Enhanced conversions** are called `IsEnhancedConversionsEnabled` at Microsoft. Adport reads the value back after an update.
- **Deleted** is an internal Microsoft status and cannot be set.

Microsoft offers no lock against changes made at the same time.

### Tags

A new tag goes into the library of the Microsoft customer that owns the account. Adport checks this owner at the preview and at approval, and rejects the change if it is different.

### Upload reports

- **Dates:** pass `date_range` with `start_utc` and `end_utc`. Microsoft describes the daily `UploadDate` as local time.
- **Filter:** `upload_channels` accepts CampaignManagementAPI, BulkAPI, WebUpload or Unknown. Without it, all channels are included.
- **Values:** counts and ratios are kept as Microsoft sends them. A ratio is not a percentage.
- **Problems:** errors are listed per goal, and `not_returned_goal_ids` names goals without a result.
- **Left out:** links to raw files and pilot fields. Raw conversion files are not downloaded.

### Not covered

Installing tags, sharing them between customers and sending online conversions through Microsoft's Conversions API.

### What was tested

On 2026-11-18, turning enhanced conversions on and off worked on a real account for paused `Url`, `Event` and `OfflineConversion` test goals. Creating a paused `OfflineConversion` goal with enhanced conversions also worked. No tag was installed, no conversion was sent and no campaign was activated.

<!-- /accordion -->
