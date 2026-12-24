# LinkedIn audiences

Show LinkedIn ads to your customers or website visitors, or leave them out. You can also see how large each audience is.

> [!IMPORTANT]
> LinkedIn has to approve customer lists for an app first. Adport Cloud is still waiting for this, so uploading and deleting lists does not work there yet. The preview tells you if the permission is missing.

## See your audiences

`linkedin_matched_audiences` lists the audiences of an ad account that come from a customer list, website visitors or other activity. It shows their size and status, and what your assistant needs to use them.

Targeting you saved to reuse is something else. See [Save an audience to reuse](linkedin-campaigns.md#save-an-audience-to-reuse).

## Upload a customer list

1. **Ask for the upload.** [Customer lists](../customer-lists.md) explains the file and the preview.
2. **Approve the preview.** LinkedIn then needs up to 48 hours to match the people.

```prompt
Upload the CSV "customers" from my media library to a new LinkedIn audience "Customers 2026".
Show me the preview first.
```

- **What LinkedIn matches:** an email, or a full name with the company. Job title and country help it find the right person.
- **Ads need 300 matched people** before LinkedIn shows them.
- **People stay** in the audience as long as you use it. If no campaign uses it for 90 days, LinkedIn deletes the people and shows it as `EXPIRED`. Upload the list again then.
- **To remove people,** use a file with the same columns as when you added them. Otherwise LinkedIn may not find them.

> [!NOTE]
> Adport hashes emails before they go to LinkedIn. Names, company, job title and country are sent readable, because LinkedIn asks for that. Leave these columns out if you do not want to share them.

## Use an audience in a campaign

Ask for it when you [create a campaign](linkedin-campaigns.md) or [change its targeting](linkedin-campaigns.md#change-targeting).

```prompt
Leave out my LinkedIn audience "Customers 2026" from the campaign "Spring webinar".
Keep the rest of the targeting. Show me the preview first.
```

The preview names each audience with its status and size, and says if it is too small. Adport refuses an audience that belongs to another ad account or that LinkedIn would not take.

## Delete an audience

`linkedin_delete_matched_audience` deletes an audience made from a customer list, with the people in it. This cannot be undone. LinkedIn refuses it while an active campaign uses the audience, or if a predictive audience is built from it. The preview names the campaigns that use it.

Audiences of website visitors can only be deleted in LinkedIn Campaign Manager.

## Technical details

<!-- accordion -->

### The permission

Customer lists need `rw_dmp_segments`. LinkedIn gives it with the product **Matched Audiences**, which you request for your developer app in the Developer Portal. If you use your own app, create a new access token with this permission after the approval and connect again.

### Two IDs for one audience

LinkedIn gives a customer list one ID for uploading and another for targeting. `linkedin_matched_audiences` returns both: `audience_id` is for `customer_list_upload` and `linkedin_delete_matched_audience`, and `targeting_urn` goes into the targeting of a campaign, under the name in `targeting_facet`. If LinkedIn does not let your connection read customer lists, `audience_id` is missing.

### Limits

An ad account can have 1,000 lists. Adport sends 5,000 people at a time. Names are shortened to 35 characters, companies to 50 and job titles to 100, because LinkedIn takes no more.

Files that were uploaded in Campaign Manager cannot be changed here. Create a new audience instead.

### What was tested

Reading customer lists worked in a live account on 2026-12-24, even without the permission. Uploading and deleting lists follows LinkedIn's documentation and is covered by simulated answers. A live test of both has to wait for the permission.

### LinkedIn references

[Customer lists](https://learn.microsoft.com/en-us/linkedin/marketing/matched-audiences/create-and-manage-segments?view=li-lms-2026-08), [people in a list](https://learn.microsoft.com/en-us/linkedin/marketing/matched-audiences/create-and-manage-segment-users?view=li-lms-2026-08), [audiences for targeting](https://learn.microsoft.com/en-us/linkedin/marketing/matched-audiences/adsegments?view=li-lms-2026-08) and [questions about matching](https://learn.microsoft.com/en-us/linkedin/marketing/matched-audiences/matched-audiences-faq?view=li-lms-2026-08), checked on 24 December 2026.

<!-- /accordion -->
