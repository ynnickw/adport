# Microsoft Ads campaigns and creative

Manage ads, images, extensions, keywords, shared budgets and experiments in Microsoft Advertising. Each change is previewed first.

## Campaigns, ad groups and ads

Read tools:

| Tool | What it shows |
| --- | --- |
| `microsoft_campaigns` | Campaigns in the account |
| `microsoft_ad_groups` | Ad groups with bids and status |
| `microsoft_ads` | Ads with their copy |
| `microsoft_keywords` | Keywords with bids, match types, status and addresses |

Tools that change something:

| Tool | What it does |
| --- | --- |
| `microsoft_create_campaign`, `microsoft_create_ad_group` | Creates a campaign or a search ad group |
| `microsoft_update_ad_group` | Changes an ad group's name or bid |
| `campaign_rename`, `ad_group_rename` | Renames a campaign or an ad group. Set `provider` to `microsoft`. An ad group also needs `campaign_id` |
| `microsoft_set_ad_group_schedule` | Changes an ad group's start and end date, or removes the end date |
| `microsoft_create_responsive_search_ad` | Creates an ad with 3 to 15 headlines and 2 to 4 descriptions |
| `microsoft_update_responsive_search_ad` | Edits the fields you supply and keeps the rest, including pinned positions |
| `microsoft_set_campaign_status`, `microsoft_set_ad_group_status`, `microsoft_set_ad_status` | Pauses or activates |
| `microsoft_delete_entity` | Deletes one campaign, ad group or ad permanently, with everything inside it |
| `microsoft_set_budget` | Changes a campaign's own daily budget |
| `microsoft_add_keywords`, `microsoft_remove_keywords` | Adds up to 100 keywords, or removes them permanently |
| `microsoft_set_keyword_bid`, `microsoft_set_keyword_status` | Changes the bid or status of one keyword |

By default, [new items start paused](../approving-changes.md).

Deleting a campaign also deletes its experiments. Past results stay in reports. For the campaign copy of an experiment, use the experiment tools below.

Dates are in the campaign's time zone, and both days are included. The start date is fixed once it has arrived. If the campaign sets the dates for all its ad groups, Adport refuses to change them on one ad group.

## Images

| Tool | What it does |
| --- | --- |
| `microsoft_images`, `microsoft_get_library_image` | Shows the account's image library with previews and alt text |
| `microsoft_upload_image` | Adds a PNG, JPEG or static GIF to the library |
| `microsoft_image_extension_associations` | Shows which image extensions use an image |
| `microsoft_delete_image` | Deletes an image that is not in use |

- **File size:** at most 76,800 bytes. Microsoft turns PNG files into JPEG and checks the dimensions.
- **Where the file comes from:** in Adport Cloud, the [media library](../creative-media.md) (`media_id`). Locally, you can also use a `file_path`.
- **After the upload,** the image is in the library but not in any ad.
- **Alt text** can only be set when you upload. To change it, upload the image again and update the places that use it.

> [!NOTE]
> The usage check only covers image extensions. An empty result does not mean that no responsive ad uses the image. Microsoft itself refuses to delete an image that is still in use.

## Extensions

Extensions are callouts, sitelinks, structured snippets and images that appear with your ads.

1. **Create the extension.** `microsoft_create_ad_extension` adds it to the account. It is not shown to anyone yet.
2. **Check it** with `microsoft_get_ad_extension`.
3. **Attach it** to an account, campaign or ad group with `microsoft_link_ad_extension`. This needs its own approval.

| Tool | What it does |
| --- | --- |
| `microsoft_ad_extensions` | Lists your extensions |
| `microsoft_ad_extension_associations` | Shows what is directly attached to an account, campaign or ad group |
| `microsoft_update_ad_extension` | Edits an extension. Needs the current version as `expected_version` |
| `microsoft_unlink_ad_extension` | Detaches it and keeps the extension |
| `microsoft_delete_ad_extension` | Deletes it permanently, everywhere it is used |

> [!WARNING]
> Extensions are shared. If you edit one, every campaign and ad group that uses it changes, including running ads. The preview lists them.

An extension cannot be paused, so it can appear as soon as you attach it to a running campaign. With [paused creation](../approving-changes.md) on, Adport only attaches it to a paused campaign or ad group, and not to the whole account.

The alt text of an image extension is separate from the alt text of the image in the library.

## Exclude searches

| Tool | What it does |
| --- | --- |
| `microsoft_negative_keywords` | Shows the negative keywords set directly on a campaign or ad group |
| `microsoft_add_negative_keywords` | Adds up to 1,000 exact or phrase negatives in one call |
| `microsoft_remove_negative_keywords` | Removes negatives by ID |

- **They cannot be paused.** New negatives apply as soon as you approve them. Removing one can make your ads appear for more searches.
- **They cannot be edited.** Add the new one, check it, then remove the old one.
- **Shared and inherited lists** are not shown or changed here.
- **Limit:** Microsoft allows 20,000 direct negatives per campaign or ad group.

## Plan keywords

These tools only read data and work with English, French or German.

| Tool | What it does |
| --- | --- |
| `microsoft_keyword_ideas` | Suggests keywords from a keyword, an HTTPS address or a Microsoft category you know |
| `microsoft_keyword_historical_metrics` | Shows past searches, competition and bid estimates for your keywords |
| `microsoft_keyword_traffic_estimates` | Estimates clicks, impressions and cost for phrase and broad keywords at a maximum bid |

- **Give locations** as Microsoft location IDs, and a search network.
- **Traffic estimates are per week.** An optional budget in the request is still per day.
- **Monthly searches** start with the newest month. Set a `date_range` to know which months you see. Otherwise, the newest month can lag by up to 72 hours.
- **At most 3,000 results.** Microsoft offers no further pages.

Estimates are not observed results or a promise. Missing values stay empty.

## Shared daily budgets

A shared budget is one daily amount for several campaigns.

1. **Create the budget** with `microsoft_create_shared_budget`. No campaign uses it yet.
2. **Read the campaign and the budget** with `microsoft_campaign_budget` and `microsoft_get_shared_budget`. Each returns a `snapshot_hash`.
3. **Attach the campaign** with `microsoft_assign_shared_budget`. Pass the two hashes as `expected_campaign_hash` and `expected_budget_hash`.

| Tool | What it does |
| --- | --- |
| `microsoft_shared_budgets` | Lists shared budgets and the campaigns in them |
| `microsoft_update_shared_budget` | Changes the name or amount. Needs a fresh `expected_snapshot_hash` |
| `microsoft_unassign_shared_budget` | Takes a campaign out and gives it its own daily budget |
| `microsoft_delete_shared_budget` | Deletes a budget that no campaign uses |

- **Adding or removing a campaign** can change how the money is split between the others.
- **Limits apply to each budget,** not to the account's total spend. A campaign you take out gets extra budget of its own, next to what remains in the shared one.
- **Performance Max, Smart Shopping and experiment campaigns** cannot be attached or detached here.

## Experiments

An experiment copies a campaign and sends part of its traffic and budget to the copy.

1. **Read the base campaign** with `microsoft_experiment_base_context`. It returns the currency, the visible active experiments and a `snapshot_hash`.
2. **Create the experiment** with `microsoft_create_experiment` and that hash as `expected_base_context_hash`. With paused creation on, the base campaign must be paused, because the copy takes over its status.
3. **Check that the copy is ready** with `microsoft_get_experiment`. Microsoft builds it in the background, so an ID alone does not mean it is finished.

| Tool | What it does |
| --- | --- |
| `microsoft_experiments` | Lists active experiments only. Read an older one by its ID |
| `microsoft_update_experiment` | Changes the name, dates or traffic split. Needs `expected_snapshot_hash` |
| `microsoft_end_experiment` | Ends it early and pauses the copy |
| `microsoft_delete_experiment` | Deletes the experiment and the copy. The base campaign stays |

> [!WARNING]
> An ended experiment cannot be edited or started again.

- **Budget:** the experiment splits the base campaign's daily budget. It does not add a second one.
- **Start date and split** can only change while Microsoft reports the status Scheduled.
- **Dates** use the base campaign's time zone, and the end date is included. Experiments may not overlap. `end_date: null` removes the end date.
- **Not possible for** campaigns with a shared budget, Dynamic Search Ads, mixed or specialized campaigns, and campaigns that are experiments themselves.
- **Not available here:** promoting an experiment, turning it into its own campaign, or testing several versions at once.

## Technical details

<!-- accordion -->

### Changes made at the same time

Microsoft offers no lock. Adport rejects a change if the `expected_version` or hash is out of date, but someone else can still edit the account at the same moment.

If the result is unclear, Adport reports the IDs it knows. Check the account before you try again. A returned ID is not a reason to create the item a second time.

### Images and extensions

- **Uploads are tied to the file's SHA-256 checksum.** Adport reads the image and its alt text back from the library.
- **Image extensions need larger images** than the library. In a live test, a 640×640 image was rejected with Microsoft's error 6235, and a 1200×628 image was accepted.
- **Extension edits** keep fields you leave out, including schedule, device preference and tracking. If an extension has content Adport does not know, the edit is refused so nothing is lost.
- **Inherited extensions** are not listed. Microsoft's own editorial status is shown as it is, and a rejection counts as a failure.

### Shared budgets

- **Complete lists:** Adport asks for all eight campaign types. Changes need `membership_complete`: the campaigns it finds must match Microsoft's `AssociationCount`.
- **Which amount counts:** the shared budget's `Amount`. The `DailyBudget` shown on a campaign can lag behind.
- **Type:** only `DailyBudgetStandard` budgets are created. Detaching sends `BudgetId: "0"`, `DailyBudget` and `BudgetType: "DailyBudgetStandard"` together, and keeps the campaign's status.
- **Your limits:** when you attach a campaign, Adport compares its current daily limit with the shared amount, in micros of the currency.

### Experiments

- **Status during setup:** Microsoft requires `ExperimentStatus: Active` as input and then moves to Creating. This does not activate the copy on its own.
- **What the hash covers:** the campaign's settings and the visible experiments, not every ad or keyword. The copy can leave out expired or old items, and Microsoft may report which ones.
- **Names:** renaming an experiment also renames the copy.
- **Paused is not Scheduled.** A paused experiment may have started before.
- **After a deletion,** Microsoft can answer with errors 6110 and 1120 for empty slots. Adport only accepts these for IDs it has just deleted.

### Keyword planning

- **`returned_count`** is the number of rows shown. `native_result_count` is what Microsoft returned before your limit.
- **`AveragePosition`** is always zero because Microsoft no longer estimates it. It is listed in `deprecated_metrics`, and `estimate_period` names the week.
- **Negative ad group IDs** in suggestions are planning groups, not your ad groups.
- **Category lookup is missing.** Microsoft's endpoint for it answered `UnsupportedEndpoint`.

### What was tested

On 2026-11-03, these worked on a real account: reading the image library, upload with alt text, creating image extensions and structured snippets, creating and deleting callouts, creating and editing sitelinks, attaching and detaching, and adding, listing and removing negative keywords. No live ad was created or activated.

Changing the alt text of an existing image was accepted by Microsoft but had no effect, so Adport does not offer it.

### Microsoft references

[Image](https://learn.microsoft.com/en-us/advertising/campaign-management-service/image?view=bingads-13), [negative keywords](https://github.com/MicrosoftDocs/Advertising/blob/fdee2fcf05a65d4837f2d171396ee345577681d2/advertising/bingads-13/campaign-management-service/getnegativekeywordsbyentityids.md), [Budget](https://learn.microsoft.com/en-us/advertising/campaign-management-service/budget?view=bingads-13), [Campaign](https://learn.microsoft.com/en-us/advertising/campaign-management-service/campaign?view=bingads-13) and [GetCampaignsByAccountId](https://learn.microsoft.com/en-us/advertising/campaign-management-service/getcampaignsbyaccountid?view=bingads-13).

<!-- /accordion -->
