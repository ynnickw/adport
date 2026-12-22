# LinkedIn Ads conversions

Check your Insight Tag, set up conversion rules and choose which campaigns use them. Nothing here installs code on your site or sends events.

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
> The Conversions API needs LinkedIn's separate `rw_conversions` permission. Your ads connection may not include it, and Adport does not add it.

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

### What was tested

Conversion rules and Insight Tag changes are tested with example data. They still need a live check.

### LinkedIn references

[Conversion tracking](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/conversion-tracking?view=li-lms-2026-08), [Conversions API](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/conversions-api?view=li-lms-2026-08) and [its types and windows](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/conversions-api-schema?view=li-lms-2026-08).

<!-- /accordion -->
