# LinkedIn Ads conversions

Check your Insight Tag, set up conversion rules, choose which campaigns use them and send leads and sales. Nothing here installs code on your site.

## Check the Insight Tag

An ad account has one Insight Tag at most.

| Tool | What it does |
| --- | --- |
| `linkedin_insight_tags` | Shows the tag, the accounts that share it and whether first-party tracking is on |
| `linkedin_insight_tag_domains` | Shows the domains where LinkedIn has seen the tag |
| `linkedin_create_insight_tag` | Creates the tag if the account has none. First-party tracking is on by default |
| `linkedin_update_insight_tag` | Turns first-party tracking on or off. Not possible for a tag that several accounts share |

Creating a tag does not install it. You or your developer must add the code to the website.

## Set up a conversion rule

1. **Read the account** with `linkedin_conversions`. It lists all rules, including disabled ones, and returns the hash that the next step needs as `expected_account_hash`.
2. **Preview the rule** with `linkedin_create_conversion`.
3. **Approve it.** The rule starts disabled and is not linked to a campaign.
4. **Turn it on** with `linkedin_update_conversion`, then link it to your campaigns.

| Setting | Options |
| --- | --- |
| Source | Insight Tag (default) or `CONVERSIONS_API` |
| Attribution window | 1, 7 or 30 days. Some Conversions API types also allow 180 or 365 days |
| Page rule | `url_match_rule_expression` with `EXACT`, `STARTS_WITH` or `CONTAINS`. Leave it out for a rule based on an event |
| Value | Must use the account's currency |

> [!NOTE]
> A rule with the source `CONVERSIONS_API` counts only what you [send to it](#send-leads-and-sales). LinkedIn has to approve that for an app first.

## Change a rule

`linkedin_get_conversion` reads one rule. `linkedin_update_conversion` changes its name, status, type, windows, attribution model, value or page rule. Pass the current hash as `expected_snapshot_hash`.

- **Fields you leave out** stay, and so do the campaign links.
- **A new page rule** replaces the old one completely.
- **To stop using a rule,** set `enabled=false`. There is no tool to delete one.
- **`NO_VALUE`** stops using the value, but does not delete the amount stored in LinkedIn.
- **Shared rules** appear with `include_shared=true` and are read-only.

## Link rules to campaigns

| Tool | What it does |
| --- | --- |
| `linkedin_campaign_conversions` | Shows the rules a campaign uses |
| `linkedin_set_campaign_conversion` | Links or unlinks one rule |

Linking a rule changes what LinkedIn measures and can optimize for. Campaign status and budget stay the same, and you can undo it with the same tool.

## Send leads and sales

Tell LinkedIn about results that the Insight Tag does not see, such as leads that became customers, orders by phone or signed contracts.

> [!IMPORTANT]
> LinkedIn has to approve sending conversions for an app first. Adport Cloud is still waiting for this. The preview tells you if the permission is missing.

1. **Have a rule** with the source `CONVERSIONS_API` that is turned on and linked to a campaign.
2. **Prepare a CSV** with one row for each lead or sale. It needs a time and something to match the person, best an email.
3. **Add it** to your [media library](../creative-media.md). On the command line, you can also pass the path of a local file.
4. **Check the preview.** It shows the events, their total value, the period and the rows that are left out.
5. **Approve it.** LinkedIn needs up to 72 hours until the events show in reports.

```prompt
Send the leads in the CSV "qualified-december" from my media library to my LinkedIn conversion "Qualified leads".
Show me the preview first.
```

> [!WARNING]
> Events cannot be taken back, and LinkedIn may count an event twice if you send it twice.

| Data | Columns |
| --- | --- |
| Event | Time, value, currency, order number, event ID, event name |
| Person | Email, phone, first and last name, your customer ID |
| Work, together with the full name | Company, job title, country |
| From your website | Click ID `li_fat_id`, IP address, Android advertising ID |
| From a LinkedIn lead form | Lead ID |

- **One rule counts one kind of event.** If a file has several, pass `event_name` to send only the rows with that name. A file without names is fine.
- **Events can be up to 90 days old.** Adport leaves out older ones, and the preview counts them.
- **Times** without an offset are read as UTC. Pass `time_zone`, such as `Europe/Berlin`, for another one. Write `2026-12-20 14:30` or `20.12.2026`.
- **Phone numbers** need a country code. If yours have none, pass `phone_country_code`, such as `49`. Numbers that can be read in two ways are left out.
- **If your Insight Tag also reports the event,** send the same event ID. LinkedIn then counts it once.

> [!NOTE]
> Adport hashes emails, phone numbers, names, customer IDs and IP addresses before they go to LinkedIn. The other data is sent as it is, because LinkedIn cannot match it otherwise. You need the right to use it for ads. The CSV stays in your media library until you delete it.

Adport sends what you approve. It does not run on your website and does not forward events by itself.

## Technical details

<!-- accordion -->

### Hashes for linking

Read the campaign with `complete_snapshot=true` to get `associations_snapshot_hash`. Pass it together with the rule's current hash. Adport reads up to 5,000 links and rejects a list that is incomplete or contains duplicates.

### Long attribution windows

Windows of 180 and 365 days only work with the types LinkedIn documents for them. Since version `202608`, these include Marketing Qualified Lead and Sales Qualified Lead.

### Rule defaults

`enabled` defaults to `false`. Adport leaves out `autoAssociationType`, so LinkedIn links no campaigns by itself. A page rule is a list of groups: all conditions in a group must match, and one matching group is enough.

### Lists and counts

LinkedIn can return a negative total. Adport treats it as unknown, not as zero rules. If the page data is missing, Adport says it does not know whether there is more.

### How changes are checked

Adport reads the settings again before and after a change and does not repeat a request. If the result is unclear, it reports the ID. That does not mean that the change failed. LinkedIn offers no lock, so someone else can still change a rule at the same moment.

First-party tracking applies to all accounts that share a tag. That is why Adport does not change it for shared tags. The tools also do not share a tag with other accounts.

### The permission to send

`linkedin_send_conversion_events` needs `rw_conversions`. LinkedIn gives it with the product **Conversions API**, which you request for your developer app in the Developer Portal. If you use your own app, create a new access token with this permission after the approval and connect again.

### Limits for sending

A file can have 20,000 events. Adport sends 5,000 at a time. If LinkedIn refuses one, it refuses all events of that request. You then see which event it is, how many were received before and which ones to send again. `events` takes up to 1,000 events directly, for cases without a file.

LinkedIn has no check for events in advance. Previews are made by Adport and show `serverValidated: false`. An event without an ID gets one from its content, so the same row always gets the same ID.

### What was tested

Conversion rules and Insight Tag changes are tested with example data. They still need a live check. Sending events is covered by simulated answers. A test in a live account has to wait for the permission.

### LinkedIn references

[Conversion tracking](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/conversion-tracking?view=li-lms-2026-08), [Conversions API](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/conversions-api?view=li-lms-2026-08), [its types and windows](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/conversions-api-schema?view=li-lms-2026-08) and [questions about sending](https://learn.microsoft.com/en-us/linkedin/marketing/conversions/conversions-faq?view=li-lms-2026-11). Sending was checked on 24 December 2026.

<!-- /accordion -->
