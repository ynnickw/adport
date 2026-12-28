# Snapchat Ads

See what your Snapchat campaigns cost and what they lead to, and prepare changes from your assistant. You approve every change before it reaches your account.

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Ad platforms** in your project and choose Snapchat Ads.
2. **Sign in with Snapchat.** Use a login that can open the ad account.
3. **Choose the accounts** your assistant may use, then save.

### Command line

You need access to the ad account in a Snap Business organization, and your own OAuth app.

1. **Create an app** in Snap Business Manager under **Business Details → OAuth Apps**.
2. **Register the redirect URI** `http://127.0.0.1:53684/callback` exactly as written.
3. **Set the app secret** as `SNAPCHAT_CLIENT_SECRET` in your terminal environment. Do not paste it into a chat.
4. **Connect:**

   ```sh
   adport connect snapchat
   ```

Add `--no-browser` to open the sign-in link in the browser you prefer. Adport checks that it can find your ad accounts before it saves anything. This connection does not use Adport Cloud.

<!-- /tabs -->

## Try it

```prompt
Report Snapchat campaign spend, swipes and attributed purchases for the last seven days.
```

```prompt
Compare Snapchat ad squads by cost per attributed purchase, where purchase data is available.
```

```prompt
Preview a 10% lower daily budget for the Snapchat campaign I name. Do not apply it yet.
```

## What you can do

The [campaign and creative guide](snapchat-campaign-setup.md) covers all of these.

| Area | Read | Change after approval |
| --- | --- | --- |
| [Campaigns, ad squads and ads](snapchat-campaign-setup.md#build-a-campaign) | Settings, status, reports | Create, edit, pause, delete |
| [Targeting](snapchat-campaign-setup.md#targeting) | Options, audience size | Countries, demographics, devices, interests |
| [Creatives and media](snapchat-campaign-setup.md#creatives) | Text, images, videos, Public Profiles | Uploads, new creatives, text edits |
| [Audiences](snapchat-campaign-setup.md#audiences) | Details and readiness | Customer lists, event audiences, lookalikes |
| [Pixels and custom conversions](snapchat-campaign-setup.md#measurement) | Pixels, apps, conversion rules | Pixel name, ad squad measurement, conversion rules |
| [Change history](snapchat-change-history.md) | Who changed what, when and with which app | |

## How to read reports

Reports cover the account, campaigns, ad squads and ads. Adport calls an ad squad an "ad group" in reports across platforms.

| Metric | What Snapchat counts |
| --- | --- |
| Clicks | Swipes (`swipes`) |
| Conversions | Attributed purchases only, not every conversion event |

- **Attribution:** 28 days after a swipe and 1 day after a view.
- **Dates:** whole days in the ad account's time zone.
- **Account totals** are added up from the campaigns, because Snapchat only reports spend for the account itself.
- **Missing values** stay empty and are never shown as zero.

A swipe is not the same as a click on another platform. See [report metrics](../reporting-semantics.md) before you compare.

## Technical details

<!-- accordion -->

### Credentials

Local credentials are stored on your machine with mode 0600. If you change the client ID, Adport does not reuse the secret of the old app.

For scripts, set `SNAPCHAT_CLIENT_ID`, `SNAPCHAT_CLIENT_SECRET` and `SNAPCHAT_REFRESH_TOKEN`. Snapchat renews refresh tokens. Adport saves the new one with stored credentials, but if you only use environment variables, you must save it yourself.

For your own hosted installation, see [platform sign-in](cloud-onboarding.md).

### Previews and changes

Snapchat offers no test mode for changes, so previews are local and say `serverValidated: false`. A preview does not prove that Snapchat accepts the change.

New campaigns are paused by default, and the preview says so if you asked for `ACTIVE`. Budgets and lifetime caps are whole micros. For a status or budget change, Adport checks who owns the campaign and sends only that field. Changes are never repeated automatically.

### Report calculations

Spend and purchase value are divided by one million. Ratios are calculated from the summed base metrics. The end date is sent to Snapchat as the start of the next day in the account's time zone, also when the clocks change.

### What was tested

Tests use synthetic accounts and Snapchat's documented responses. They do not prove live access, live changes or Snapchat's approval of your app.

### Snapchat references

Checked on 2026-08-31 for Ads API v1: [authentication](https://developers.snap.com/marketing-api/Ads-API/authentication), [organizations](https://developers.snap.com/marketing-api/Ads-API/organizations), [ad accounts](https://developers.snap.com/marketing-api/Ads-API/ad-accounts), [campaigns](https://developers.snap.com/marketing-api/Ads-API/campaigns) and [measurement](https://developers.snap.com/marketing-api/Ads-API/measurement).

<!-- /accordion -->
