# Google Ads conversion goals

Choose which conversions a Google Ads campaign optimizes for: the account's default goals, its own selection, or a custom goal.

## The three kinds of goals

| Goal | What the campaign optimizes for |
| --- | --- |
| Account default goals | The goals set for the whole account, such as *Purchase · Website* |
| Campaign-specific standard goals | Its own choice of those goals. Later changes to the account's goals no longer apply to it |
| Custom goal | A named list of conversion actions, whether or not they are primary |

> [!IMPORTANT]
> A campaign with a custom goal also keeps bidding on the standard goals that are still turned on for it. Turn them off if it should use only the custom goal.

## Change a campaign's goal

```prompt
Show which conversion goals my campaigns use.
Then preview switching the campaign I name to the custom goal "Leads" only.
```

1. **Read goals and campaigns.** Call `google_custom_conversion_goals` with up to 50 `campaign_ids`. It returns the custom goals and a plain summary for each campaign.
2. **Create a custom goal** with `google_create_custom_conversion_goal` if you need one. Give it a `name` and 1 to 100 enabled `conversion_action_ids`. It is not attached to any campaign yet.
3. **Preview the change** with `google_set_campaign_conversion_goal` for 1 to 50 campaigns. You see the goals before and after for each one.
4. **Approve it.** Either every campaign changes or none does. See [Approve changes](../approving-changes.md).

Campaign status and budget stay as they are. Campaigns that already match are shown as *No change*.

## Options

| You want | Set |
| --- | --- |
| A custom goal | `goal: { type: "CUSTOM_GOAL", custom_conversion_goal_id, expected_goal_hash }` |
| Only the custom goal | The same, with `standard_goals: "DISABLE_ALL"` |
| The account's goals again | `goal: { type: "ACCOUNT_DEFAULT" }` |
| Your own choice of standard goals | `standard_goals` as a list of `{ category, origin, biddable }` |

- **Every standard goal you list** must exist on every selected campaign.
- **Account defaults** cannot be combined with `standard_goals`.
- **Each campaign needs** a custom goal or at least one standard goal that is turned on.

## Limits

- **Editing a custom goal:** rename, change or remove it in Google Ads. Adport can only create one.
- **Tracking owned by another account:** a custom goal must be created in the account that owns the conversion tracking. Adport names that account, and you select it to continue.
- **Goals of another account:** if a campaign uses a goal your account cannot read, you only see its `resource_name` and cannot assign it. Check it in Google Ads or select the owning account.
- **Campaign types:** Google decides which goals a campaign type supports. App campaigns use their own setting.

## Technical details

<!-- accordion -->

### Hashes against outdated changes

Each goal has a `snapshot_hash`. Pass it as `expected_goal_hash`. When you supply `campaign_ids`, the answer also has a `snapshot_hash` for the whole selection. Pass that one as `expected_snapshot_hash` with the same `campaign_ids`, in any order.

### Long lists

Pass `next_cursor` as `after_goal_id` to read more goals. Campaigns appear on every page. Removed goals only appear with `include_removed`.

### What is sent to Google

Google's names for the levels are `goal_config_level: CUSTOMER` for account defaults and `goal_config_level: CAMPAIGN` for the campaign's own goals.

- **Custom goal:** a campaign that still follows the account gets `goalConfigLevel: CAMPAIGN` and `customConversionGoal` together (mask `goal_config_level,custom_conversion_goal`).
- **Another custom goal:** a campaign that is already on `CAMPAIGN` only gets the new `custom_conversion_goal`.
- **Standard goals only:** the level is set to `CAMPAIGN` before the `biddable` flags change.

Google's guide says its system would switch the level by itself. Adport sets it explicitly, so the result does not depend on that.

### If something goes wrong

Google checks the change with `validateOnly: true` in the preview and again at approval. Afterwards, Adport reads the campaigns again and compares level, goal and flags.

If Google rejects the request with details, nothing was changed. If the connection breaks, Google has a server error or the result does not match, Adport reports the outcome as unconfirmed and does not try again. Check the campaigns first.

### Google references

[Campaign goals guide](https://developers.google.com/google-ads/api/docs/conversions/goals/campaign-goals), [`ConversionGoalCampaignConfig`](https://developers.google.com/google-ads/api/reference/rpc/v25/ConversionGoalCampaignConfig), and the v25 definitions of [custom goals](https://github.com/googleapis/googleapis/blob/97f6460c3558c1435d7fd001a9251f8df058ae2f/google/ads/googleads/v25/resources/custom_conversion_goal.proto), [campaign configuration](https://github.com/googleapis/googleapis/blob/97f6460c3558c1435d7fd001a9251f8df058ae2f/google/ads/googleads/v25/resources/conversion_goal_campaign_config.proto) and [campaign goals](https://github.com/googleapis/googleapis/blob/97f6460c3558c1435d7fd001a9251f8df058ae2f/google/ads/googleads/v25/resources/campaign_conversion_goal.proto).

<!-- /accordion -->
