# X Ads conversion measurement

Read X's own conversion data, inspect your website and app events, and manage impression and click trackers.

## Read conversion data

`x_conversion_stats` returns the conversions X recorded for campaigns, line items or promoted posts. Normal [X reports](x.md#reporting) do not include them.

```prompt
Show X website conversions for the campaign I name in the last 14 days,
for the placement ALL_ON_TWITTER. Keep the attribution types separate.
```

| Setting | Rule |
| --- | --- |
| Type | `WEB_CONVERSION` or `MOBILE_CONVERSION`, one per request |
| Items | Up to 20 campaigns, line items or promoted posts |
| Period | Up to 30 days, in the account's time zone, including the first and last day |
| `placement` | Required. The result only covers this placement |

> [!IMPORTANT]
> These numbers are X's raw values. Adport does not calculate revenue, CPA or ROAS from them, does not convert currencies and does not show missing data as zero.

Attribution types, event types, sale amounts and order quantities stay separate.

## Check website and app events

These tools only read. They install nothing and send no events.

| Tool | What it does |
| --- | --- |
| `x_web_event_tags`, `x_get_web_event_tag` | Shows website conversion events. The code is shown as text only |
| `x_app_event_tags`, `x_get_app_event_tag` | Shows app events with their type, retargeting settings and attribution windows |

You cannot create or delete website or app events here.

## Send conversions

`x_send_conversion_events` sends website conversions such as purchases or sign-ups. The steps and columns are in [Send conversions](../send-conversions.md).

1. **Create the event** in Events Manager in X Ads, if you have none. Use its name in your file.
2. **Copy the Pixel ID** from Events Manager. X does not list it through its API.
3. **Send the events.** Each one needs an email, a phone number, the click ID `twclid`, or an IP address with browser.

X cannot check events in advance. It has no documented limit per request for websites, so Adport sends 500 at a time. If X takes fewer events than it got, the result shows a warning. X does not say which ones it left out.

## Manage trackers

A tracker reports impressions or clicks of a line item to an address you supply.

| Tool | What it does |
| --- | --- |
| `x_tracking_tags`, `x_get_tracking_tag` | Shows existing trackers |
| `x_create_tracking_tag` | Adds an `https` tracker to a line item that is not a draft |
| `x_update_tracking_tag` | Changes the address only |
| `x_delete_tracking_tag` | Removes the tracker. There is no known way to restore it |

> [!WARNING]
> Tracker changes can affect measurement on active ads immediately. They do not change status, budgets or bids.

## Technical details

<!-- accordion -->

### How tracker changes are checked

Updates and deletion need the tracker's current configuration hash. Adport checks it again when you approve and reads the tracker afterwards. If the result is unclear, it returns the known IDs and does not try again. X offers no lock against other changes at the same moment.

### Conversion data format

Results are marked `normalized: false`. Longer or older periods use X's report jobs. Adport checks the scope and IDs of a job before it returns the result.

### Lists

`with_total_count` only works on the first page. If X does not say whether there is another page, Adport reports the list as unconfirmed.

### What was tested

Tags, trackers, conversion data and sending conversions are tested with example data. Live X access, and use in Claude or ChatGPT, is not confirmed. Tools to create website events are missing because X's documentation does not yet describe the request and answer in enough detail.

### X references

Checked on 2026-11-05: [tracking tags](https://docs.x.com/x-ads-api/campaign-management/reference#tracking-tags), [app events](https://docs.x.com/x-ads-api/measurement/mobile-conversions#app-event-tags), [analytics](https://docs.x.com/x-ads-api/analytics), [X's MCP reference](https://docs.x.com/x-ads-api/mcp/reference) and [the web event fields in X's Ruby SDK](https://github.com/xdevplatform/twitter-ruby-ads-sdk/blob/0b6759a21236617ba5c4f39178e7a73fc1a4ae4e/lib/twitter-ads/measurement/web_event_tag.rb).

<!-- /accordion -->
