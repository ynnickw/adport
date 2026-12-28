# Send conversions

Tell your ad platforms about sales and leads their pixels do not see, such as purchases in a store, orders by phone or leads that became customers. Eight platforms read the same CSV.

## Send a file

1. **Prepare a CSV** with a header row and one row for each sale or lead. It needs a time and something to match the person, best an email and a phone number.
2. **Add it** to your [media library](creative-media.md). On the command line, you can also pass the path of a local file.
3. **Ask for the preview.** It shows the events, their total value, the period and the rows that are left out.
4. **Approve it.** The platform uses the events for reports and to optimize your ads.

```prompt
Send the store sales in the CSV "sales-december" from my media library to Snapchat.
They are purchases in euros. Show me the preview first.
```

> [!WARNING]
> Events cannot be taken back.

## What each platform takes

| Platform | Takes | How old | Needs first |
| --- | --- | --- | --- |
| [Meta](providers/meta-server-events.md) | Website, store, phone, leads | 7 days, stores 62 | A pixel |
| [TikTok](providers/tiktok-events.md) | Website, store, phone, leads | Stores 28 days | A pixel or event set |
| [LinkedIn](providers/linkedin-conversions.md#send-leads-and-sales) | Leads and sales | 90 days | A conversion rule |
| [Snapchat](providers/snapchat-campaign-setup.md#send-conversions) | Website, store, phone | 7 days, stores 28 | A pixel |
| [X](providers/x-measurement.md#send-conversions) | Website | X decides | An event in Events Manager |
| [OpenAI](providers/openai.md#send-conversions) | Website, store, phone, email | 7 days | A source and a conversions key |
| [Spotify](providers/spotify.md#send-conversions) | Website, app, store | 30 days | A dataset and a credential |
| [Gravity](providers/gravity.md#send-conversions) | Website, app, store, phone, email, chat | Gravity decides | An API key |

[Google](providers/google-conversions.md), [Microsoft](providers/microsoft-offline-conversions.md), [Pinterest](providers/pinterest.md#conversion-tracking) and [Reddit](providers/reddit-audiences.md#send-conversion-events) also take conversions, but as prepared records instead of a CSV. Apple Ads and eBay count installs and sales themselves and take no events.

## What a row can contain

This is the same on every platform in the table. Its guide lists the extra columns and rules.

| Data | Columns |
| --- | --- |
| Event | Name, time, value, currency, order number, event ID |
| Person | Email, phone, your customer ID |
| From your website | Page address, IP address, browser, the click ID of the platform |

- **The same for all rows:** pass the name and currency once in `defaults`.
- **Other column names:** Adport knows the usual names in English and German. Use `columns` for others.
- **Currencies** are codes such as `EUR`. Rows with a code that does not exist are left out.
- **Times** without an offset are read in the time zone of the ad account. The preview shows it. Write `2026-12-20 14:30` or `20.12.2026`. Dates with slashes are left out, because day and month can be confused.
- **Phone numbers** need a country code. If yours have none, pass `phone_country_code`, such as `49`. Numbers that can be read in two ways are left out.

Adport leaves out rows that break a rule of the platform, and the preview counts them.

> [!NOTE]
> Adport hashes emails, phone numbers and customer IDs before they go out. IP address, browser and click IDs are sent as they are, because platforms cannot match them otherwise. You need the right to use the data for ads. The CSV stays in your media library until you delete it.

## Technical details

<!-- accordion -->

### Sending the same event twice

Each event has an ID. If your data has none, Adport makes one from the event itself, so the same row always gets the same ID and the platform can recognize the copy. If your pixel also reports the event, send the ID your pixel uses. Otherwise it can count twice.

### Limits

A file can have 20,000 events. Adport sends them in parts. If a platform refuses a part, you see how many events it received before.

### Not covered

Adport sends what you approve. It does not run on your website and does not forward events by itself. For every website order, use the integration of your shop system.

<!-- /accordion -->
