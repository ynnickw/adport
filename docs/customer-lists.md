# Customer lists

Show ads to people who already bought from you, leave them out, or find similar people. You upload one normal CSV, and Adport prepares it for each ad platform.

## Upload customers

1. **Add the CSV** to your [media library](creative-media.md). On the command line, you can also pass the path of a local file.
2. **Ask for the upload.** Name the platform and the audience, or ask for a new one.
3. **Check the preview.** It shows how many people can be used, which data is matched, and which rows and columns are left out.
4. **Approve it.** The platform then needs some time to update the audience.

```prompt
Upload the CSV "customers" from my media library to a new TikTok audience "Customers 2026".
Show me the preview first.
```

Your assistant uses the tool `customer_list_upload` for this. To use the same file on several platforms, ask for each of them. You approve each upload separately.

> [!IMPORTANT]
> Adport hashes the data before it leaves for the ad platform. Some platforms want a few columns readable, and the preview names them. You still need the right to use it for ads. The CSV stays in your media library until you delete it.

## What each platform matches

| Platform | Data | Needed before ads show | Ready after |
| --- | --- | --- | --- |
| [Google Ads](providers/google-audiences.md) | Email, phone, or full name with postal code and country | 100 matched people | Up to 24 hours |
| [Meta](providers/meta-audiences.md) | Email, phone, name, address, your customer ID, advertising ID | Meta decides | Up to 24 hours |
| [Microsoft](providers/microsoft-audiences.md#upload-a-customer-list) | Email | 300 matched people | Up to 48 hours |
| [TikTok](providers/tiktok-custom-audiences.md) | Email, phone, advertising ID | 1,000 matched people | Up to 48 hours |
| [Snapchat](providers/snapchat-campaign-setup.md#customer-lists) | Email, phone, advertising ID | Snapchat decides | Snapchat decides |
| [Pinterest](providers/pinterest-audiences.md) | Email or advertising ID | 100 matched people | Pinterest decides |
| [Reddit](providers/reddit-audiences.md) | Email, advertising ID | 1,000 matched people | Reddit decides |
| [X](providers/x-audiences.md) | Email, phone, advertising ID, X username | 100 matched people | 6 to 8 hours |
| [LinkedIn](providers/linkedin-audiences.md#upload-a-customer-list) | Email, or full name with company | 300 matched people | Up to 48 hours |

An advertising ID is the ID a phone uses for ads, called IDFA on iPhones and GAID on Android.

- **Not everyone is matched.** People may use another email address on the platform.
- **Google needs a permission and two answers from you** before the first upload. See [Google audiences](providers/google-audiences.md#upload-a-customer-list).
- **Microsoft needs one answer from you** each time you add or replace people: whether you accept its Customer Match terms.
- **LinkedIn has to approve customer lists for an app first.** Adport Cloud is still waiting for this. The preview tells you if the permission is missing.
- **Pinterest takes one kind of data per upload.** Adport uses the one that more people have.

## Prepare the file

Any CSV with a header row works, for example an export from your shop or from Excel. It can have up to 100,000 rows.

- **Columns:** Adport knows the usual names in English and German, such as `Email`, `Phone` or `Telefonnummer`. Use `columns` for others.
- **Phone numbers** need a country code. If yours have none, pass `phone_country_code`, such as `49`. Numbers that can be read in two ways are left out.
- **Already hashed?** Values that are SHA-256 stay as they are.
- **Other columns** are ignored. The preview names them.

## Change a list

| You want to | `action` | Where |
| --- | --- | --- |
| Add people | `add` | All nine platforms |
| Remove people, for example after they object | `remove` | All nine platforms |
| Replace the whole list | `replace`. Everyone who is not in the file is removed | Google Ads, Meta, Microsoft and TikTok |

You can only change customer lists that your ad account owns. To replace a list on another platform, create a new audience and use it in your ads.

> [!WARNING]
> A change affects running ads that use the audience.

## Technical details

<!-- accordion -->

### How the data is prepared

Adport brings each value into the form the platform asks for and hashes it with SHA-256. Emails are trimmed and written in lowercase. People listed twice are sent once.

| Platform | Difference |
| --- | --- |
| Meta | Advertising IDs are not hashed, because Meta asks for that |
| Google Ads, TikTok, X | Phone numbers are hashed with a leading `+` |
| Google Ads | Gmail addresses are hashed without dots and everything after `+`. Postal code and country are not hashed, because Google asks for that |
| LinkedIn | Names, company, job title and country are not hashed, because LinkedIn asks for that |
| Meta, Snapchat | Phone numbers are hashed as digits only |
| Reddit | Emails are hashed without dots, other special characters and everything after `+` in front of the `@`. Advertising IDs keep their case |

Short lists can be passed as `people` instead of a file. Adport hashes them before it stores the request for approval.

### If an upload stops

Large lists are sent in several requests. If a platform stops in the middle, you see how many entries it took and the ID of a new audience. You can send the same list again. Nobody is counted twice.

If the answer of a platform gets lost, the message says that it did not confirm the upload. The audience may already have changed.

If an upload stops in the middle while you replace a list on Meta or Microsoft, the audience holds only the people sent so far. On Google Ads, it can still hold the people from before. In both cases, send the whole list again.

### Previews

No platform says in advance how many people it will match. Previews are made by Adport and show `serverValidated: false`. The platform can still refuse the list when you approve it, for example because you have not accepted its terms. Google checks your access and the audience during the preview, but not the people.

### What was tested

These steps were tested in live accounts with made-up people:

- **Microsoft:** creating, filling, replacing and deleting a list.
- **Meta:** creating a list, adding and removing people, replacing and deleting it.

The other platforms follow their documentation and are covered by simulated answers. Reddit's own page does not describe how to prepare emails. Adport follows the guides of its partners [Tealium](https://docs.tealium.com/server-side-connectors/reddit-custom-audiences-connector/) and [Fivetran](https://fivetran.com/docs/activations/destinations/available-destinations/reddit) for this.

### Platform references

Checked on 23 December 2026: [Google](https://developers.google.com/data-manager/api/devguides/audiences/google-ads/customer-match), [Microsoft](https://learn.microsoft.com/en-us/advertising/campaign-management-service/applycustomerlistuserdata?view=bingads-13), [Meta](https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/guides/custom-audiences), [TikTok](https://ads.tiktok.com/help/article/how-to-create-a-custom-audience-with-a-customer-file), [Snapchat](https://developers.snap.com/api/marketing-api/Ads-API/audience-creation/customer-lists), [Pinterest](https://help.pinterest.com/en/business/article/audience-targeting), [Reddit](https://business.reddithelp.com/articles/Knowledge/about-match-keys), [X](https://docs.x.com/x-ads-api/audiences) and, on 24 December, [LinkedIn](https://learn.microsoft.com/en-us/linkedin/marketing/matched-audiences/create-and-manage-segment-users?view=li-lms-2026-08).

<!-- /accordion -->
