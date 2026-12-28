# Meta campaigns and ad sets

Set up sales and lead campaigns, choose the audience and the dates, and copy, rename or delete what you have.

## Set up a sales or lead campaign

1. **Find your pixel.** `meta_list_pixels` lists the pixels of the ad account and when each one last received data.
2. **Create the campaign** with `meta_create_campaign` and the objective `OUTCOME_SALES` or `OUTCOME_LEADS`.
3. **Create the ad set** with `meta_create_ad_set`. Pass the pixel and the event you want more of, such as `PURCHASE` or `LEAD`.
4. **Add the ads** with `meta_create_ads`, and look at them first with `meta_preview_ad`. See [Ads and previews](meta-ad-creation.md).
5. **Review and turn on.** New campaigns, ad sets and ads are paused under the default limits.

```prompt
Create a paused Meta sales campaign for Germany that optimizes for purchases of my pixel.
Use 30 euros a day, women aged 25 to 45, from 1 to 31 March. Show me each preview.
```

> [!IMPORTANT]
> Choose the event before you create the ad set. Adport cannot change it later. Copying an ad set keeps its event, so create a new one instead.

## Choose what to optimize for

| `promoted_object` | Use it for |
| --- | --- |
| `pixel_id` with `custom_event_type` | A standard event on your website, such as `PURCHASE`, `LEAD` or `ADD_TO_CART` |
| `pixel_id` with `custom_event_type` `OTHER` and `custom_event_str` | An event with your own name |
| `custom_conversion_id` | One of your [custom conversions](meta-conversions.md) |
| `page_id` with `destination_type` `ON_AD` | An instant form on Facebook or Instagram |
| `application_id` with `object_store_url` | An app. See [App campaigns](meta-app-campaigns.md) |

- **Default goal:** with an event or a custom conversion, the ad set uses `OFFSITE_CONVERSIONS`. Without `promoted_object`, it uses `LINK_CLICKS`, and the preview says so in a sales or lead campaign.
- **Objective:** a traffic or awareness campaign cannot optimize for conversions. Adport stops the request and names the objectives that can.
- **Pixel check:** the preview shows the name of the pixel and the day it last received data.
- **Names, not numbers:** the preview shows places, languages, interests and audiences by the names Meta uses, so you can check them before you approve.

## Choose the audience

Pass `countries` for a broad audience, or `targeting` for a narrower one. `meta_search_targeting` finds the IDs that Meta needs.

| `type` | What it finds |
| --- | --- |
| `detailed` | Interests, behaviors and demographics by name |
| `browse` | Meta's own list, for example all behaviors |
| `suggestions` | Options similar to the ones in `related_to` |
| `adgeolocation` | Countries, regions and cities |
| `adlocale` | Languages |

- **Limit a search** with `category`, for example `behaviors`, `family_statuses` or `life_events`.
- **Advantage+ audience** lets Meta deliver beyond your choices. It stays off when you choose ages, genders, interests or audiences, unless you set `advantage_audience` to `true`.
- **Change it later** with `meta_update_targeting`. Pass the complete audience, because what you leave out is removed.

## Set budget and dates

| Field | What it does |
| --- | --- |
| `daily_budget_cents` | Daily budget in the smallest unit: `3000` is 30 euros, or 3000 yen |
| `lifetime_budget_cents` | Budget for the whole run. Needs `end_time` |
| `start_time`, `end_time` | Time with offset, such as `2027-03-01T08:00:00+01:00` |

Leave out both budgets if the campaign has its own. Meta needs at least 24 hours between start and end. The preview shows the times in the time zone of the ad account.

## Copy

| Tool | What it does |
| --- | --- |
| `campaign_duplicate` | Copies a campaign with its ad sets and ads |
| `ad_group_duplicate` | Copies an ad set with its ads, also into another campaign with the same objective |
| `ad_duplicate` | Copies an ad, also into another ad set |

These tools work on every ad platform, see [Copy campaigns](../duplicate-campaigns.md). For Meta, set `provider` to `meta`.

- **Paused:** the copy itself always starts paused. The ad sets and ads inside keep their on or off setting, so they start when you turn the copy on.
- **How deep:** `include` limits the copy, for example to a campaign with its ad sets but without ads.
- **Dates:** ad sets keep their dates unless you pass new ones. If an ad set has already ended, you need new dates.
- **EU ads:** Meta refuses a copy when the original ad set names no advertiser or payer.
- **Size:** one approval copies up to 50 objects.

> [!WARNING]
> A copy brings its own budgets. Two running copies can spend twice as much as before.

## Change the dates

At Meta, the dates belong to the ad set. `meta_set_ad_set_schedule` changes them. Write times with their offset, such as `2027-01-31T23:59:59+01:00`.

- **No end date:** send `end_time: null`. An ad set with a lifetime budget always needs an end date.
- **Start date:** Meta does not let you change it once the ad set has started.
- **Restart:** an ad set that has ended but is still active can start to spend again as soon as you move its end date. The preview tells you when this applies.

## Rename and delete

| Tool | What it does |
| --- | --- |
| `campaign_rename`, `ad_group_rename` | Renames a campaign or an ad set. Set `provider` to `meta` |
| `meta_delete_campaign` | Deletes a campaign with all its ad sets and ads |
| `meta_delete_ad_set` | Deletes an ad set with all its ads |
| `meta_delete_ad` | Deletes an ad |

> [!WARNING]
> Meta cannot restore what you delete. The preview counts the ad sets and ads that go with it. Pause instead if you may need them again.

## Technical details

<!-- accordion -->

### What Meta checks in advance

Meta checks new ad sets, new names, new dates and the copy of a single ad during the preview. Deletions and copies of campaigns and ad sets have no such check. Their previews show `serverValidated: false`, and Meta decides when you approve.

### How copies work

Adport copies the campaign first and confirms that it is paused. Then it copies the ad sets and the ads one by one. If a part cannot be copied, the rest stays, and `details.failed` in the result lists the part with Meta's reason.

A refused ad does not stop the others. Adport stops when three copies in a row fail for a reason that concerns the next one too, such as a rate limit, missing access or no clear answer, and after three minutes.

A copied ad is a new ad with the same creative, so it keeps the post with its likes and comments. Meta reviews it again.

### Limits and project rules

The budgets of copied ad sets count towards your budget limits. The name of a copied campaign must match the name pattern in the [project brief](../cloud/project-brief.md).

### Meta references

[Ad set](https://developers.facebook.com/docs/marketing-api/reference/ad-campaign/), [campaign copies](https://developers.facebook.com/docs/marketing-api/reference/ad-campaign-group/copies/), [ad set copies](https://developers.facebook.com/docs/marketing-api/reference/ad-campaign/copies/), [ads](https://developers.facebook.com/docs/marketing-api/reference/adgroup/) and [detailed targeting](https://developers.facebook.com/docs/marketing-api/audiences/reference/detailed-targeting/), checked on 23 December 2026.

<!-- /accordion -->
