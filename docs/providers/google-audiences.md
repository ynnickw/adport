# Google Ads audiences

Bring your customers into Google Ads, then show them ads, leave them out, or see how they behave compared with everyone else.

```prompt
Upload the CSV "customers" from my media library to a new Google Ads audience "Customers 2026".
Show me the preview first.
```

```prompt
Leave the audience "Customers 2026" out of my campaign "New customers".
```

## Upload a customer list

1. **Give Adport the permission once.** Customer lists use the same extra permission as conversion imports. See [Turn on Data Manager](google-conversions.md#turn-on-data-manager).
2. **Ask for the upload.** [Customer lists](../customer-lists.md) explains the file and the preview.
3. **Answer two questions.** Your assistant asks them each time you add or replace people:
   - Do you accept Google's [Customer Match policy](https://support.google.com/adspolicy/answer/6299717) for this ad account?
   - Did everyone in the list agree to the use of their data for ads? Or does nobody in it live in the EEA, the UK or Switzerland?
4. **Approve the preview.** It shows both answers. Google then needs up to 24 hours.

> [!IMPORTANT]
> Adport passes your answers on to Google. Only say yes if it is true.

To see what Google did with the list, ask after about 30 minutes:

```prompt
Did Google process my customer list? How many people were matched?
```

## Use an audience

`google_set_audience` puts an audience into one campaign or ad group:

| `use` | What happens |
| --- | --- |
| `observe` | Everyone still sees your ads. Reports show these people separately |
| `target` | Only these people see your ads |
| `exclude` | These people never see your ads |
| `none` | The audience is taken out |

> [!WARNING]
> `target` limits a running campaign right away. Google also has one setting for all audiences of a campaign, so the others change with it. The preview tells you when this happens.

Not every ad account may target its customer lists. Google asks for 90 days of history and more than 50,000 US dollars of spend in total. Observing and excluding also works for smaller accounts.

## Look up and delete

| Tool | What it does |
| --- | --- |
| `google_audiences` | Lists audiences with their kind, size and match rate. With `audience_id`, it also shows where one is used |
| `google_delete_audience` | Deletes an audience of this account. The preview shows which campaigns use it |

Audiences that Google manages, such as "All visitors", cannot be deleted.

## Technical details

<!-- accordion -->

### Who Google can match

Google matches people by email, phone, or by first name, last name, postal code and country together. If one of these four is missing, Adport leaves the other three out for this person. The list needs at least 100 matched people before Google shows ads to it.

People stay in a new list for as long as Google allows, which is 540 days. Upload them again to keep them longer.

### Replacing a list

Google adds the new people first. Then Adport asks it to remove everyone who was added before that moment. In between, the audience can be empty or hold both for a short time.

### The result of an upload

`customer_list_upload` returns an `upload_receipt`. Pass it to `google_audiences` within 7 days to see the status, the match rate as a range such as "51 to 60%", and the reasons for people Google did not take. The receipt only works for the ad account it was made for.

### Campaign or ad group

Google allows the choice between observing and targeting either on the campaign or on its ad groups. If the campaign already has it, `google_set_audience` refuses a different choice for one of its ad groups.

### What was tested

Listing audiences and the previews for observing, targeting and excluding were checked with a live ad account. Google checks these previews itself. Uploads follow Google's documentation and are covered by simulated answers, not yet by a test in a live account.

### Google references

Checked on 23 December 2026: [Customer Match](https://developers.google.com/data-manager/api/devguides/audiences/google-ads/customer-match), [targeting settings](https://developers.google.com/google-ads/api/docs/targeting/targeting-settings) and [Customer Match policy](https://support.google.com/adspolicy/answer/6299717).

<!-- /accordion -->
