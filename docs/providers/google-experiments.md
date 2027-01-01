# Google Ads experiments

Test a change on part of a campaign's traffic, compare it with the original, then apply it or end the test. [Who can apply a preview?](../approving-changes.md)

## Run an experiment

1. **Read the campaign.** Call `google_experiment_context` with `base_campaign_id`. It returns the budget, bidding and a `base_snapshot_hash`.
2. **Create the experiment** with `google_create_experiment`. It gets a control and one or more treatments, and does not run yet.
3. **Edit the treatment.** Google makes a draft copy of your campaign. Change its ads, keywords, bids or budget with the normal Google Ads tools.
4. **Start it** with `google_schedule_experiment`. Google works on this in the background.
5. **Check that it started** with `google_experiment_operation`, then look for problems with `google_experiment_async_errors`.
6. **Finish.** End the experiment, apply the treatment to the original, or turn it into its own campaign.

> [!WARNING]
> Starting an experiment can start spending. Google has no paused start, so Adport blocks this step while the limit that keeps new campaigns paused (`paused_creation`) is on. See [Approve changes](../approving-changes.md).

## What you can test

The original campaign must match the type and have its own daily budget, not a shared one.

| Type | For |
| --- | --- |
| `SEARCH_CUSTOM` | Search campaigns |
| `DISPLAY_CUSTOM` | Display campaigns |
| `HOTEL_CUSTOM` | Hotel campaigns |
| `YOUTUBE_CUSTOM` | Video campaigns. The video subtype is required |
| `PMAX_REPLACEMENT_SHOPPING` | Replacing a Shopping campaign with Performance Max |

- **Traffic** must add up to 100%, and each arm needs a unique name.
- **Google also limits** dates, the number of arms and which campaigns are eligible.
- **Not covered:** experiments inside one campaign, asset optimization tests and campaign mix tests.

## Tools

### Look at experiments

| Tool | What it does |
| --- | --- |
| `google_experiments` | Lists experiments with their settings, state and latest operation |
| `google_experiment_context` | Shows one experiment with its original, draft and treatment campaigns, budgets and bidding |
| `google_experiment_operation` | Checks a start or promotion that is still being processed |
| `google_experiment_async_errors` | Lists the errors Google found while processing |

### Set up and edit

| Tool | What it does |
| --- | --- |
| `google_create_experiment` | Creates the experiment with its control and treatment arms |
| `google_update_experiment` | Changes details, dates and goals |
| `google_add_experiment_arms` | Adds treatments and adjusts the traffic of the others |
| `google_update_experiment_arms` | Changes names or traffic |
| `google_remove_experiment_arms` | Removes arms and adjusts the rest |
| `google_remove_experiment` | Removes the experiment. The original campaign stays, but Google may remove its draft and treatment copies |

Arms can only be changed before the experiment starts. Afterwards, there must be one control and 100% traffic, unless you remove all arms.

### Start and finish

| Tool | What it does |
| --- | --- |
| `google_schedule_experiment` | Starts the experiment |
| `google_end_experiment` | Stops it immediately. The treatment campaigns stay |
| `google_promote_experiment` | Applies the treatment's settings to the original campaign |
| `google_graduate_experiment` | Turns a treatment into its own campaign. It needs its own daily budget, not shared or used by another campaign |

Starting, promoting and graduating need `confirm_serving_changes: true`. This does not override a limit of your project. The preview shows the effect on budgets in micros and assumes the highest configured amount.

## Technical details

<!-- accordion -->

### Hashes against outdated changes

| Before you | Read with | Pass |
| --- | --- | --- |
| Create | `base_campaign_id` | `base_snapshot_hash` as `expected_base_hash` |
| Edit, start or finish | `experiment_id` | `experiment_snapshot_hash` as `expected_experiment_hash` |
| Graduate | Also `campaign_budget_id` | Also `budget_snapshot_hash` as `expected_budget_hash` |

Adport checks the hash in the preview and at approval, and Google checks the request with `validateOnly`. The hash covers the returned settings, campaigns and budgets, but not every ad, keyword or target. Google offers no lock, so someone else can still change the account at the same moment.

### New drafts are paused

New experiments stay in the state `SETUP`. Adport sets the new draft campaigns to `PAUSED` if your project requires it, then checks their status and budgets. It does not pause the original campaign.

The preview shows `serverValidated: false` in this case, because Google cannot check the pause of a draft that does not exist yet. If this follow-up step fails partly, you get the IDs that were created. Adport does not start or create anything again.

### Find the drafts

Drafts are hidden in normal reads. Set `include_drafts: true` on `google_gaql` or `google_ads` to see them and their ad copy. The tools for ad groups, keywords, responsive search ads, bidding, budgets and assets accept draft IDs. Not every setting of every campaign type can be edited this way.

### Processing states

After you approve a start or promotion, you see `ACCEPTED_FOR_PROCESSING` and `processed: false`. The state then becomes success, failure or unknown. A finished operation does not prove that ads are running or how they perform. Adport never repeats, cancels or resubmits an operation by itself.

### Google references

Google Ads API v25: [system-managed experiments](https://developers.google.com/google-ads/api/docs/experiments/system-managed), [asynchronous errors](https://developers.google.com/google-ads/api/docs/experiments/async-errors), [experiment service](https://github.com/googleapis/googleapis/blob/492a18f4cccdac9f4fd7d5f5e5bea3db8b64aec0/google/ads/googleads/v25/services/experiment_service.proto) and [experiment arm](https://github.com/googleapis/googleapis/blob/492a18f4cccdac9f4fd7d5f5e5bea3db8b64aec0/google/ads/googleads/v25/resources/experiment_arm.proto). No extra Google permission is needed.

<!-- /accordion -->
