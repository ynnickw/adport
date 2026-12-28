# LinkedIn Ads lead forms

Write a lead form with your assistant, attach it to an ad and check which form each ad uses. Adport never reads the leads people submit.

## Create a form

1. **Read the account's forms** with `linkedin_lead_forms`. The result includes the hash that the next step needs as `expected_account_hash`.
2. **Preview the form** with `linkedin_create_lead_form_draft`. Supply the parts below.
3. **Approve it.** The form is always created as a draft and is not linked to an ad.

| Part | Required | Notes |
| --- | --- | --- |
| Name | Yes | Up to 200 characters |
| `creation_locale` | Yes | The main language. Every translated text must include it |
| Headline | Yes | Can be translated |
| Questions | At least one | LinkedIn's standard fields, your own text questions or multiple choice. You can require a work email |
| Legal information | Yes | Privacy policy link, disclaimer and consent checkboxes |
| Description | No | Can be translated |
| Thank-you message | No | With a button |
| `hidden_fields` | No | Up to 20 |

> [!NOTE]
> Adport has no tool to publish a form.

## Edit or archive a form

| Tool | What it does |
| --- | --- |
| `linkedin_get_lead_form` | Reads one form and its `snapshot_hash` |
| `linkedin_update_lead_form` | Changes a form. Pass the hash as `expected_snapshot_hash` |
| `linkedin_archive_lead_form` | Archives a published form |

What you can edit depends on the form's status:

| Status | You can change |
| --- | --- |
| `DRAFT` | Everything, including name, questions, language and hidden fields |
| `PUBLISHED` | Headline, description, privacy link, disclaimer and thank-you message. LinkedIn may reject this for forms used in InMail or Conversation Ads |

- **Lists and translations** you supply replace the old ones. This applies to questions, consents and hidden fields.
- **Everything else** stays as it is.
- **To remove a part,** use `clear_fields` for the description, disclaimer or thank-you message.

> [!WARNING]
> Archiving can stop the form and the ads that use it, and Adport cannot restore it. If you change questions, check the field mapping in your CRM.

## Create a lead ad

1. **Read the form and campaign** with `linkedin_lead_ad_context`. It returns the hashes you need.
2. **Create the ad** with `linkedin_create_sponsored_ad` and the extra field `lead_form`. To reuse the post of another ad, use `linkedin_create_reference_ad`.
3. **Review the preview.** The post behind a new ad can be opened by anyone with the link, but does not appear in the feed. You confirm this with `confirm_public_post: true`.
4. **Activate the campaign** separately when you are ready.

The campaign's format must match the ad:

| Ad | Campaign format |
| --- | --- |
| Text, image or article | `STANDARD_UPDATE`, `LEAD_GENERATION_FORM_SPONSORED_CONTENT` or none |
| Video | `SINGLE_VIDEO` or `VIDEO_LEAD_GENERATION_FORM_SPONSORED_CONTENT` |
| Carousel | `CAROUSEL` or `LEAD_GENERATION_FORM_CAROUSEL_SPONSORED_CONTENT` |
| Document | `SPONSORED_UPDATE_NATIVE_DOCUMENT` or none |

If a campaign has no format, LinkedIn takes the format of its first ad.

Message, Conversation and Event ads are not supported here.

### Documents can be used once

A lead ad needs a document that no other ad uses. Upload a fresh PDF and create a new ad. Adport checks all ads in the account first. If it cannot read them all, or there are more than 5,000, it stops.

## Change the form on an ad

`linkedin_creative_lead_form` shows the ad's current form and button. `linkedin_set_creative_lead_form` changes them.

- **Draft ads:** you can choose another form.
- **Other ads:** the form stays, and only the button label can change. That can affect a running ad.
- **Archived forms** cannot be selected.

## Technical details

<!-- accordion -->

### Fields of `lead_form`

| Field | Use |
| --- | --- |
| `form_id` | The form, as text |
| `label` | The button label |
| `expected_form_hash`, `expected_campaign_hash` | From `linkedin_lead_ad_context` |
| `expected_source_hash` | Also required when you reuse a post |
| `confirm_public_post` | Must be `true` for a new post |
| `gated_preview_page_count` | How many pages of a document people see before the form. Sent as `gatedLeadgenPreviewPageCount` |

### Document preview pages

An ad with `gated_preview_page_count` is created in two steps: the post, then the ad. This needs Page write permission as well as ads access. If the second step fails, Adport returns the post ID and the approval cannot be used again.

### Status of new ads

A draft ad stays a draft. If you ask for `ACTIVE`, the paused-creation rule turns it into `PAUSED`.

### Permissions

`rw_ads` is enough to manage forms. Reading submitted leads needs LinkedIn's separate Lead Sync permission, which Adport does not request.

### How changes are checked

Form IDs are text, because some are too long for a normal number. After a change, Adport reads the form again and compares all fields, including the ones you left out. LinkedIn checks a form only when the change is applied. If the result is unclear, Adport returns the IDs it knows and does not try again.

A published form that no ad uses may allow more edits in LinkedIn. Adport does not assume this.

### What was tested

Forms and lead ads were tested with example data only. A live form on an ad, live Page permission and a live publication are not confirmed. The lead-ad rules were checked against LinkedIn's documentation on 2026-11-05.

### LinkedIn references

[Lead forms](https://learn.microsoft.com/en-us/linkedin/marketing/lead-sync/leadsync?view=li-lms-2026-08), [form fields](https://learn.microsoft.com/en-us/linkedin/marketing/lead-sync/lead-sync-schema?view=li-lms-2026-08), [partial updates](https://linkedin.github.io/rest.li/spec/protocol#partial-update), [creatives](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-creatives?view=li-lms-2026-08), [campaign objectives](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/campaign-objectives?view=li-lms-2026-08) and [document ads](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/advertising-targeting/version/document-ads?view=li-lms-2026-08).

<!-- /accordion -->
