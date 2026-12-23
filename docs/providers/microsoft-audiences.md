# Microsoft Ads audiences

Upload your customers, build remarketing lists from your website visitors, and choose which audiences a campaign or ad group reaches or excludes.

## See your audiences

| Tool | What it shows |
| --- | --- |
| `microsoft_audiences` | The audiences your account can use |
| `microsoft_get_audience` | One audience with its settings and a `snapshot_hash` |
| `microsoft_audience_usage` | Where a remarketing or customer list, and similar lists made from it, are used |
| `microsoft_audience_targets` | The audiences of one type on a campaign or ad group |

If Microsoft gives no size for a list, Adport shows it as unavailable. Microsoft does not return its automatic lists: All Visitors, All Converters and Smart Remarketing Lists.

## Upload a customer list

1. **Ask for the upload.** [Customer lists](../customer-lists.md) explains the file and the preview.
2. **Answer one question.** Your assistant asks it each time you add or replace people: do you accept Microsoft's [Customer Match terms](https://go.microsoft.com/fwlink/?linkid=2106709) for this ad account?
3. **Approve the preview.** It shows your answer. Microsoft then needs up to 48 hours.

> [!IMPORTANT]
> Adport passes your answer on to Microsoft. Read the terms before you say yes.

- **Only emails are matched.** Microsoft takes no phone numbers or other data yet.
- **People stay** in a list that Adport creates until you remove them. The preview tells you if an existing list only keeps them for some days.
- **Ads need 300 matched people** before Microsoft uses the list.

## Create a remarketing list

You need a UET tag that your account can already use. [Conversion goals](microsoft-conversions.md#tracking-tags) explains tags.

1. **Choose the visitors** with one of the rules below.
2. **Set how long people stay on the list,** from 1 to 180 days.
3. **Preview and approve** `microsoft_create_remarketing_list`.

| Rule | Who is on the list |
| --- | --- |
| `PageVisitors` | People who visited certain pages |
| `PageVisitorsWhoVisitedAnotherPage` | People who visited one page and also another |
| `PageVisitorsWhoDidNotVisitAnotherPage` | People who visited one page but not another |
| `CustomEvents` | People who triggered an event |

A new list is not attached to any campaign. Creating it does not install a tag, send events or upload customer data.

## Edit or delete a list

- **Edit:** `microsoft_update_remarketing_list` needs the current `expected_snapshot_hash`. Fields you leave out stay as they are. A new `rule` replaces all conditions of the old one.
- **Delete:** `microsoft_delete_remarketing_list` only works when the list is not used anywhere. For a customer list, it needs `audience_type: CustomerList`.

> [!WARNING]
> Deleting a list also deletes the similar lists made from it. The preview shows them. Editing a list changes every campaign that uses it.

You can only change lists that belong to the selected account and are not shared.

## Use an audience in a campaign

| Tool | What it does |
| --- | --- |
| `microsoft_add_audience_target` | Adds an audience to a campaign or ad group, or excludes it |
| `microsoft_set_audience_target_bid` | Sets a bid adjustment from -90 to 900 percent, in whole numbers |
| `microsoft_set_audience_target_mode` | Switches between restricting the ads and only adjusting bids |
| `microsoft_remove_audience_target` | Removes an audience or an exclusion |

### Restrict or only adjust bids

| Mode | Effect |
| --- | --- |
| `TargetAndBid` | The ads only reach people in your audiences |
| `BidOnly` | The ads reach everyone, with adjusted bids for your audiences. This is the default |

> [!WARNING]
> The mode applies to all included audiences of the campaign or ad group. Switching it can greatly change who sees your ads. Exclusions always apply.

### Rules

- **Choose one level.** Included audiences cannot be on both a campaign and its ad groups. Exclusions can, and Microsoft then applies both.
- **Audience targets cannot be paused.** With [paused creation](../approving-changes.md) on, the campaign or ad group must be paused when you add one.
- **Performance Max** only accepts exclusions on the campaign. It has no mode to set. Included audiences use asset group signals, which are not covered here.
- **With automated bidding,** Microsoft can treat a bid adjustment as a signal.

## Technical details

<!-- accordion -->

### Hashes to pass

| Tool | Needs |
| --- | --- |
| `microsoft_add_audience_target` | `expected_audience_snapshot_hash`, and `expected_target_and_bid` for an included audience |
| `microsoft_set_audience_target_bid`, `microsoft_remove_audience_target` | `expected_snapshot_hash` |
| `microsoft_set_audience_target_mode` | `expected_context_hash` from `microsoft_audience_targets` |

The hash of a list leaves out its size and the campaign types it supports, because Microsoft changes those. Microsoft offers no lock against changes made at the same time.

### Conditions in PageVisitors

Conditions are arranged in groups and compare the page address or the referrer.

| `normal_form` | Inside a group | Between groups |
| --- | --- | --- |
| Conjunctive | OR | AND |
| Disjunctive | AND | OR |

### Limits of the usage check

The check covers audience targets, combined lists and the audience signals of the account. It handles up to 200 campaigns, 2,000 ad groups and fewer than 100 signals. If the account is larger, or a campaign type is not supported, the check fails and the list cannot be deleted here.

For Performance Max, it includes campaign exclusions and the separate signal library.

### Checks when you add an audience

Adport checks the other level for all eight supported audience types and stops if the check is incomplete or the campaign has more than 50 ad groups.

Microsoft replaces the whole `TargetSetting.Details` list when the mode changes. Adport keeps the entries for other target types and checks the result. If a result is partial or unclear, it reports the IDs it knows and does not try again.

### Not covered

- Changing shared or customer-level audiences.
- Audience signals for asset groups, and more audience formats.

Microsoft's internal `AIPrompt` type is left out. `CustomSegment` is only listed if you ask for it. `Custom`, `InMarket` and `Product` audiences can be used as targets.

<!-- /accordion -->
