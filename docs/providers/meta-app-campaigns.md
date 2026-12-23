# Meta app campaigns

Set up campaigns that promote your app on Facebook and Instagram, including iOS campaigns with SKAdNetwork attribution.

## Create an app campaign

1. **Find your app.** `meta_advertisable_applications` lists the apps your ad account can promote, with their Meta application ID and store links.
2. **Create the campaign** with `meta_create_campaign` and the objective `OUTCOME_APP_PROMOTION`.
3. **Create the ad set** with `meta_create_ad_set`. Give it the app and its store link again.
4. **Add creatives and ads.** These are separate steps. See [Creative tools](../creative-tools.md).

You approve each step. See [Approve changes](../approving-changes.md).

> [!NOTE]
> The Meta application ID is not the number in your App Store link. Use the ID from the first step.

## Required fields

| Field | Campaign | Ad set |
| --- | --- | --- |
| `promoted_object.application_id` | Required for SKAdNetwork | Required |
| `promoted_object.object_store_url` | Required for SKAdNetwork, otherwise optional | Required |
| `is_skadnetwork_attribution` | Turns on SKAdNetwork | Not used |
| `user_os` | Not used | Optional targeting by operating system |
| `promoted_object.custom_event_type` | Not used | Optional event inside the app, such as `PURCHASE` |

> [!IMPORTANT]
> Decide on SKAdNetwork when you create the campaign. Adport cannot add a missing app to an existing SKAdNetwork campaign.

An ad set with an app optimizes for `APP_INSTALLS`. With an event inside the app, it uses `OFFSITE_CONVERSIONS`. Billing uses `IMPRESSIONS` by default. For audience, budget and dates, see [Campaigns and ad sets](meta-campaigns.md).

## Check an existing campaign

`meta_get_campaign` and `meta_list_campaigns` show the SKAdNetwork setting and the connected app, if Meta returns them.

## Technical details

<!-- accordion -->

### What Adport checks

Before the preview and again at approval, Adport checks that:

- the campaign belongs to the selected ad account and promotes an app
- the app and store link match those of the campaign, if it has them
- the app is in the account's list of apps

Adport never picks an app for you or switches to another one. Meta offers no lock, so someone else can still change the campaign at the same moment.

### What Meta checks

Meta checks the preview with `execution_options=["validate_only"]`. It decides about operating systems, attribution, the app store, the account and bidding. Your limits for paused creation and budgets apply as usual.

### Store links and long lists

Store links can use `http` or `https`, including the older `http://itunes.apple.com/...` links that Meta returns. They cannot contain a login or a `#` fragment. Adport does not open the link.

To read more apps, pass `next_cursor` as `after` with the same `account_id` and filters. Adport does not ask Meta for app credentials.

### Meta references

Business SDK: [AdAccount](https://github.com/meta/facebook-python-business-sdk/blob/99b5e2db19e60e63f753154b36dad684cbbd3088/facebook_business/adobjects/adaccount.py), [AdPromotedObject](https://github.com/meta/facebook-python-business-sdk/blob/99b5e2db19e60e63f753154b36dad684cbbd3088/facebook_business/adobjects/adpromotedobject.py), [Application](https://github.com/meta/facebook-python-business-sdk/blob/99b5e2db19e60e63f753154b36dad684cbbd3088/facebook_business/adobjects/application.py) and [Targeting](https://github.com/meta/facebook-python-business-sdk/blob/99b5e2db19e60e63f753154b36dad684cbbd3088/facebook_business/adobjects/targeting.py).

<!-- /accordion -->
