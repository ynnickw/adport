# Meta conversions from your server

Tell Meta about sales and leads that your pixel does not see, such as purchases in a store, orders by phone or leads that became customers. Then check how well Meta can use your events.

## Send conversions

1. **Prepare a CSV** with one row for each sale or lead. It needs a time and something to match the person, best an email or phone number.
2. **Add it** to your [media library](../creative-media.md). On the command line, you can also pass the path of a local file.
3. **Ask for the preview.** It shows the events, their total value, the period and the rows that are left out.
4. **Approve it.** Meta uses the events for reports and to optimize your ads.

```prompt
Send the store sales in the CSV "sales-december" from my media library to my Meta pixel.
They are purchases in euros. Show me the preview first.
```

> [!WARNING]
> Events cannot be taken back. Meta also counts events that you send with a test code.

### What a row can contain

| Data | Columns |
| --- | --- |
| Event | Name, time, value, currency, order number, event ID, where it happened |
| Person | Email, phone, first name, last name, city, state, postal code, country, your customer ID |
| From your website | Page address, IP address, browser, `fbclid`, `fbc`, `fbp`, lead ID |

- **The same for all rows:** pass the name, place and currency once in `defaults`.
- **Other column names:** Adport knows the usual names in English and German. Use `columns` for others.
- **Times** without an offset are read in the time zone of the ad account. Write `2026-12-20 14:30` or `20.12.2026`. Dates with slashes are left out, because day and month can be confused.
- **Phone numbers** need a country code. If yours have none, pass `phone_country_code`, such as `49`. Numbers that can be read in two ways are left out.

### What Meta accepts

| Event | Rule |
| --- | --- |
| Store sales | Up to 62 days old |
| Everything else | Up to 7 days old |
| Purchases | Need a value and a currency |
| Website events | Need the page address and the browser |

Adport leaves out rows that break a rule, and the preview counts them. Meta would refuse all events of a request otherwise.

> [!IMPORTANT]
> Adport hashes customer data before it goes to Meta. IP address, browser, click IDs and lead IDs are sent as they are, because Meta cannot match them otherwise. You still need the right to use the data for ads. The CSV stays in your media library until you delete it.

## Check the quality of your events

`meta_event_quality` shows for each website event of a pixel:

- **Match quality** from 0 to 10, and which customer data arrives with the event.
- **Problems** that Meta found, such as missing values, and what to do about them.
- **Server coverage:** how many pixel events also arrive from your server, and Meta's goal.
- **Delays**, and the ad sets and spend that depend on the event.

```prompt
How good are the events of my Meta pixel? Tell me what to fix first and why.
```

Meta rates website events only. App events, store sales and events from a CRM are not included.

## Not covered

Adport sends what you approve. It does not run on your website and does not forward events by itself. For every website order, use the integration of your shop system or Meta's Conversions API. App events and events from Messenger or WhatsApp are not supported.

## Technical details

<!-- accordion -->

### Sending the same event twice

Each event has an ID. If your data has none, Adport makes one from the event itself, so the same row always gets the same ID. Within 48 hours, Meta keeps only the first copy of an event with the same name and ID. If your pixel also reports the event, send the ID your pixel uses. Otherwise Meta may count it twice, and the preview says so.

### Limits

A file can have 20,000 events. Adport sends 1,000 at a time. If Meta stops in the middle, you see how many events it received. `events` takes up to 1,000 events directly, for cases without a file.

### Pixels and store sales

The pixel must belong to the selected ad account. Store sales need a dataset, which is Meta's name for a pixel that takes events from every source. Adport says so if yours is not one yet.

### Previews

Meta has no check for events in advance. Previews are made by Adport and show `serverValidated: false`. See [Approve changes](../approving-changes.md).

### What has been tested

The quality check and previews were tried in a live ad account, on a pixel without website events. Sending follows Meta's documentation and is covered by simulated answers, not yet by a test in a live account.

### Meta references

[Conversions API](https://developers.facebook.com/documentation/ads-commerce/conversions-api/using-the-api), [customer data](https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/customer-information-parameters) and [Dataset Quality API](https://developers.facebook.com/documentation/ads-commerce/conversions-api/dataset-quality-api), checked on 23 December 2026.

<!-- /accordion -->
