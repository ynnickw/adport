# TikTok conversions from your server

Tell TikTok about sales and leads that your pixel does not see, such as purchases in a store, orders by phone or leads that became customers.

## Send conversions

1. **Prepare a CSV** with one row for each sale or lead. It needs a time and something to match the person, best an email and a phone number.
2. **Add it** to your [media library](../creative-media.md). On the command line, you can also pass the path of a local file.
3. **Ask for the preview.** It shows the events, their total value, the period and the rows that are left out.
4. **Approve it.** TikTok uses the events for reports and to optimize your ads.

```prompt
Send the store sales in the CSV "sales-december" from my media library to TikTok.
They are purchases in euros. Show me the preview first.
```

> [!WARNING]
> Events cannot be taken back.

### Where the events go

| Events | Go to | What each one needs |
| --- | --- | --- |
| Sales in a store or by phone | Offline event set | Email or phone, at most 28 days old, a standard name such as `Purchase` |
| What became of a lead from a TikTok lead form | CRM event set | The lead ID from TikTok |
| Website events | Pixel | Page address, and an email, phone, customer ID, `ttclid`, `ttp`, or IP address with browser |

Adport leaves out rows that break a rule, and the preview counts them. TikTok would refuse all events of a request otherwise.

### Create an event set

An event set is the place in TikTok that collects your store sales or leads. `tiktok_event_sets` shows the ones you have. If you have none, ask for one.

```prompt
Create a TikTok event set for the sales in my stores.
```

> [!IMPORTANT]
> TikTok counts store sales only for ads that track the event set. New campaigns do that by themselves, unless you turn it off. For ads you already have, choose the event set in TikTok Ads Manager.

### What a row can contain

| Data | Columns |
| --- | --- |
| Event | Name, time, value, currency, order number, event ID |
| Person | Email, phone, your customer ID |
| From your website | Page address, IP address, browser, `ttclid`, `ttp` |
| From a lead form | TikTok's lead ID |

- **The same for all rows:** pass the name and currency once in `defaults`.
- **Other column names:** Adport knows the usual names in English and German. Use `columns` for others.
- **Times** without an offset are read in the time zone of the ad account. Write `2026-12-20 14:30` or `20.12.2026`. Dates with slashes are left out, because day and month can be confused.
- **Phone numbers** need a country code. If yours have none, pass `phone_country_code`, such as `49`. Numbers that can be read in two ways are left out.
- **Lead IDs** are long numbers. Store that column as text, because Excel shortens them.

> [!NOTE]
> Adport hashes emails, phone numbers and customer IDs before they go to TikTok. IP address, browser, click IDs and lead IDs are sent as they are, because TikTok cannot match them otherwise. You still need the right to use the data for ads. The CSV stays in your media library until you delete it.

## If TikTok denies access

Error `40001` means that TikTok has not approved the developer app for events yet, or that your TikTok user cannot use this pixel or event set. In Adport Cloud, only the owner of the app can ask TikTok for the permission. Connect TikTok again after that. See [Pixel permission recovery](tiktok.md#pixel-permission-recovery).

## Not covered

Adport sends what you approve. It does not run on your website and does not forward events by itself. For every website order, use the integration of your shop system or TikTok's Events API. App events are not supported, because TikTok takes them only from advertisers it has chosen.

## Technical details

<!-- accordion -->

### Sending the same event twice

Each event has an ID. If your data has none, Adport makes one from the event itself, so the same row always gets the same ID. Within 48 hours, TikTok keeps only the first copy of an event with the same name and ID. If your pixel also reports the event, send the ID your pixel uses. Otherwise TikTok counts it twice.

### Old events

TikTok does not count store sales after 28 days, so Adport leaves them out. For websites and leads, your attribution window decides. For leads it is 7 days after a click, unless you changed it. The preview says how many events are older than 7 days.

### Limits

A file can have 20,000 events. Adport sends 1,000 at a time. If TikTok refuses one, you see which event it is and how many were received before. `events` takes up to 1,000 events directly, for cases without a file. An account can have 50 CRM event sets, and 10 offline event sets that new campaigns track.

### Your own event names

Websites and leads can have events with your own names. They are for reports and audiences only. TikTok cannot optimize ads for them.

### Tests and previews

TikTok has no check for events in advance. Previews are made by Adport and show `serverValidated: false`. See [Approve changes](../approving-changes.md). With `test_event_code`, events also appear in the **Test Events** tab of TikTok Events Manager.

### What has been tested

Everything follows TikTok's documentation and is covered by simulated answers, not yet by a test in a live account.

### TikTok references

[Report events](https://business-api.tiktok.com/portal/docs?id=1771101303285761), [supported events](https://business-api.tiktok.com/portal/docs?id=1771101186666498), [offline setup](https://business-api.tiktok.com/portal/docs?id=1771101027431425) and [CRM setup](https://business-api.tiktok.com/portal/docs?id=1835052338764993), checked on 23 December 2026.

<!-- /accordion -->
