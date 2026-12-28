# Meta custom conversions

Define which website events count as a conversion in Meta Ads, check how a definition performs and keep the list tidy.

## Create a custom conversion

1. **Choose the pixel.** It must be available to the selected ad account. Its ID is the `event_source_id`.
2. **Describe the event.** Supply Meta's `rule` as JSON and a category in `custom_event_type`.
3. **Preview and approve** `meta_create_custom_conversion`. Adport then reads the new definition again to confirm it.

```prompt
Preview a Meta custom conversion for visits to the page "/thank-you". Use my website pixel and the lead category.
```

These tools only support website pixels, not app, offline or messaging events. Creating a definition installs no tracking, sends no events and adds nothing to an ad set. To send sales or leads yourself, see [Conversions from your server](meta-server-events.md).

## Tools

### Look at conversions

| Tool | What it does |
| --- | --- |
| `meta_list_custom_conversions` | Lists the definitions of an ad account |
| `meta_get_custom_conversion` | Shows one definition with its settings |
| `meta_custom_conversion_stats` | Reads Meta's statistics for a time range you choose |
| `meta_custom_conversion_usage` | Shows which ad sets in the selected account use it |

An empty statistics page means Meta returned no data. It does not prove that there were no events.

### Change conversions

| Tool | What it does |
| --- | --- |
| `meta_create_custom_conversion` | Creates a website conversion |
| `meta_update_custom_conversion` | Changes the name, description or default value |
| `meta_delete_custom_conversion` | Deletes a definition that no visible ad set uses |

> [!WARNING]
> A new default value can affect measurement and optimization wherever the conversion is used. Edits and deletions need `acknowledge_shared_effects: true`.

- **The rule, pixel and category** cannot be changed. Create a new conversion instead.
- **Fields you leave out** stay as they are. An empty description clears it.
- **Shared conversions** that belong to another account cannot be read or changed. The list leaves them out and says how many there are.

### Default value

`default_conversion_value` goes to Meta exactly as you enter it. Meta does not document clearly whether it uses whole units or cents, so Adport does not convert it. The result shows the value you sent and the value Meta reports. If they differ, you get a warning. Check the value in Meta before you rely on it.

## Delete a conversion

1. **Check where it is used** with `meta_custom_conversion_usage`.
2. **Remove it from those ad sets.** Adport refuses the deletion if it finds a use, if the check could not finish or if the conversion is archived or unavailable.
3. **Preview and approve** the deletion. Adport checks the usage again first.

> [!CAUTION]
> A deleted conversion cannot be restored. Adport only sees the selected ad account, so check yourself whether other accounts use it. Meta may keep historical reports.

## Technical details

<!-- accordion -->

### Hashes against outdated changes

To edit, pass the `snapshot_hash` as `expected_snapshot_hash`. To delete, pass the `context_hash` from the usage check as `expected_context_hash`. The hash covers the rule, source, details, default value and archive state, but not the last event time or the pixel's name. Meta offers no lock, so someone else can still change the conversion at the same moment.

### Previews and unclear results

Meta offers no `validate_only` check here. Previews only read data and show `serverValidated: false`. Adport checks the JSON structure, and Meta checks the rule and whether the account is eligible when you approve. See [Approve changes](../approving-changes.md).

If a result is unclear, Adport does not try again. If Meta already returned an ID, the error contains it.

### What the usage check covers

It reads up to 5,000 active, paused and archived ad sets or 50 pages of the selected account, and looks at `promoted_object.custom_conversion_id`. `scan_complete` shows whether everything was read. It does not cover past use.

After a deletion (`DELETE`), Adport confirms that the conversion is archived or missing from the full list. An error 400 or 403 does not count as proof.

### Statistics and long lists

Statistics keep Meta's `aggregation`, `data` and `timestamp` unchanged. Adport does not add them up or guess a currency.

A page has at most 100 definitions. Pass `next_cursor` as `cursor` with the same account and filters to read more. New conversions are sent with `action_source_type: website`.

### Permissions in Adport Cloud

The assistant finds these tools with `capabilities_list`. The connection must allow the tools, and changes also need write permission.

### What was tested

The request formats were checked against Meta's Business SDK, and tests cover ownership, previews, edits, usage limits and unclear results with made-up responses. This does not prove that an account is eligible or that a change works in a live account.

Meta's SDK: [v25.0.3 account](https://github.com/meta/facebook-python-business-sdk/blob/542e10e31c40f7925f9ac03c000922a2fd0a2365/facebook_business/adobjects/adaccount.py), [v25.0.3 custom conversion](https://github.com/meta/facebook-python-business-sdk/blob/542e10e31c40f7925f9ac03c000922a2fd0a2365/facebook_business/adobjects/customconversion.py), [v26.0.3 custom conversion](https://github.com/meta/facebook-python-business-sdk/blob/99b5e2db19e60e63f753154b36dad684cbbd3088/facebook_business/adobjects/customconversion.py) and [v26.0.3 statistics](https://github.com/meta/facebook-python-business-sdk/blob/99b5e2db19e60e63f753154b36dad684cbbd3088/facebook_business/adobjects/customconversionstatsresult.py).

<!-- /accordion -->
