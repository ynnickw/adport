# Spotify Ads

Report on Spotify Ads, adjust budgets and delivery, and prepare campaign drafts from your assistant. You approve every change before it reaches your account.

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Ad platforms** in your project and choose Spotify Ads.
2. **Sign in with Spotify.** Use a login that can open the advertising account.
3. **Choose the accounts** your assistant may use, then save.

### Command line

1. **Create an app** in the [Spotify developer dashboard](https://developer.spotify.com/dashboard) and select **Ads API**.
2. **Register the redirect URI** `http://127.0.0.1:53685/callback` exactly as written.
3. **Accept the Ads API terms** in Ads Manager for your client ID. It can take an hour until Spotify allows access. See [Spotify's quick start](https://developer.spotify.com/documentation/ads-api/quick-start).
4. **Set the app secret** as `SPOTIFY_CLIENT_SECRET` in your terminal environment.
5. **Connect** and enter your client ID:

   ```sh
   adport connect spotify
   ```

Add `--no-browser` to open the sign-in link yourself. Adport checks that it can find your ad accounts before it saves the connection.

<!-- /tabs -->

This connection is for advertising accounts. It does not control music, playlists or playback.

## Try it

```prompt
Summarize Spotify Ads spend, impressions and clicks by campaign for the last seven days.
```

```prompt
Look at the Spotify ad set I name. Explain its budget type and whether delivery is on.
```

```prompt
Preview an unpublished Spotify campaign draft. Do not publish or launch any ads.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| Published campaigns and ad sets | Settings, budgets, delivery | Campaign status, names, ad set budget, ad set delivery |
| [Campaign drafts](spotify-campaign-setup.md) | Drafts, ad text and media | Create, edit, check, publish, delete |
| [Audio, images and video](spotify-campaign-setup.md#upload-media) | Assets and processing status | Upload, rename |
| [Audiences](spotify-campaign-setup.md#audiences) | Audiences, estimates | Event and engagement audiences, lookalikes |
| [Reports](spotify-campaign-setup.md#insights-and-exports) | Performance, insights, change history | CSV exports |
| [Pixels, datasets and apps](spotify-campaign-setup.md#measurement-resources) | Settings, diagnostics | Create, edit, share |
| [Conversions API credentials](#conversions-api-credentials) | IDs and storage status | Create, store, revoke |

### Change what is running

| Tool | What it does |
| --- | --- |
| `spotify_set_campaign_status` | Pauses or activates a campaign |
| `spotify_set_budget` | Changes an ad set's budget. Daily stays daily, lifetime stays lifetime |
| `campaign_rename`, `ad_group_rename` | Renames a published campaign or ad set. Set `provider` to `spotify` |
| `spotify_set_ad_set_schedule` | Changes the start and end of a published ad set. An end can be moved but not removed |
| `spotify_set_ad_set_delivery` | Turns an ad set on or off |
| `ad_set_status` | Pauses or activates one ad. Set `provider` to `spotify` |

New campaigns always start as drafts. Spotify's direct way to create a campaign has no status field, so Adport could not guarantee that it starts paused.

## How to read reports

- **Conversions** are purchases (`PURCHASES`). Conversion value is revenue (`REVENUE`).
- **Attribution** follows Spotify's own rules. Adport does not align it with other platforms.
- **Hidden values:** Spotify holds back some numbers for privacy (`-5`). They stay empty, and Adport does not calculate a cost per purchase from them.
- **Dates** are in UTC and include the first and last day. A date range covers at most 90 days.
- **Long reports** say when they are cut off at the limit you asked for.

See [report metrics](../reporting-semantics.md) before you compare platforms.

## Conversions API credentials

Spotify's Conversions API (CAPI) receives conversion events from your own systems. It needs a credential, which Adport can create and store without showing it to your assistant. Adport uses it only for [events you approve](#send-conversions).

| Tool | What it does |
| --- | --- |
| `spotify_capi_credentials` | Lists credential IDs, creation dates and whether Adport stores them |
| `spotify_create_capi_credential` | Creates a long-lived credential and stores it |
| `spotify_store_capi_credential` | Stores one existing credential that you choose |
| `spotify_revoke_capi_credential` | Revokes a credential and removes Adport's copy |

1. **Read the credentials** for the `account_id` and `dataset_id`. The result includes three hashes.
2. **Preview the change** with those hashes. Creating and storing need `acknowledge_credential_access: true`. Revoking needs `acknowledge_ingestion_effects: true`.
3. **Approve it.**

> [!WARNING]
> Revoking a credential can stop systems that send events with it. Disconnecting Spotify or deleting your Adport project does not revoke credentials. Revoke them yourself when access should end.

If creation ends without a clear result, do not repeat it. List the credentials again, compare the IDs and store the active one you intended to create.

## Send conversions

Send sales, leads and sign-ups of the last 30 days from your website, app or store with `spotify_send_conversion_events`. The steps and columns are in [Send conversions](../send-conversions.md).

- **Before the first time,** the dataset needs a CAPI integration and a [credential stored in Adport](#conversions-api-credentials). Spotify can take 20 minutes to accept a new one.
- **Purchases** need an amount above 0 and a currency.
- **Your own events** use the names `CUSTOM_EVENT_1` to `CUSTOM_EVENT_5`.
- **Times** without an offset are read as UTC, because Spotify does not say which time zone an account uses.

Spotify has no test mode, so Adport checks the events by itself.

## Technical details

<!-- accordion -->

### Connection credentials

Local credentials are saved in a file that only your user can read. When you connect again, Adport reuses the stored client ID and secret, unless you set others in your environment.

For scripts, set `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` and `SPOTIFY_REFRESH_TOKEN` together. Complete stored credentials take priority. Renewed refresh tokens are saved for stored connections only. Do not commit credentials or paste them into logs.

### How Conversions API credentials are kept

- **On your machine:** separate files under `ADPORT_HOME/resource-credentials`, with directory mode `0700` and file mode `0600`.
- **In hosted Adport:** encrypted in a private table, tied to the project and the exact dataset. Browser sessions cannot read it.
- **Never shown:** secrets do not appear in previews, results, pending changes or the audit log.
- **Separate from sign-in:** reconnecting Spotify does not overwrite them. `adport disconnect spotify` deletes the copies on your machine, but they stay valid at Spotify until you revoke them.

Developers who create the provider directly must supply a private `ResourceSecretStore` first.

### What is known about sending

The request follows Spotify's [CAPI Setup Guide](https://developer.spotify.com/documentation/ads-api/guides), read on 25 December 2026. It names no limit per request and no maximum age. Adport sends 100 events at a time. The 30 days, the amount above 0 and the 20 minutes come from [MetaRouter](https://docs.metarouter.io/docs/spotify-capi), a partner integration. One made-up lead was sent live on 25 December 2026, and Spotify's diagnostics counted it.

### Checks on Conversions API credentials

The dataset must be shared only with the selected account. Adport checks its business, its sharing and its CAPI connection before it contacts Spotify, and again when you approve. Spotify sets no expiry you could configure, and has no lock against changes by others.

If Spotify revoked a credential but removing Adport's copy failed, list the credentials and preview again. Adport then removes the inactive copy without a second revocation. If storing fails, Adport does not revoke the new credential on its own.

### Report formats

Spend in reports is in normal currency units, while budgets are sent in micros. Ratios are calculated from the base metrics. Previews are local and do not claim that Spotify has checked the change.

### What was tested

Automated tests use synthetic responses. They do not prove that your account has every permission. Spotify test accounts with `NO_DELIVERY_NO_BILLING` cannot deliver, so their reports are empty. For live checks, see [what was tested for drafts](spotify-campaign-setup.md#what-was-tested).

Spotify's own documentation has inconsistent examples for paging totals and report warnings. Adport does not rely on them.

### Spotify references

Checked on 2026-08-31: [businesses](https://developer.spotify.com/documentation/ads-api/reference/v3.0/getBusinesses), [ad accounts](https://developer.spotify.com/documentation/ads-api/reference/v3.0/getAdAccountsInBusiness), [campaigns](https://developer.spotify.com/documentation/ads-api/reference/v3.0/getCampaigns), [campaign updates](https://developer.spotify.com/documentation/ads-api/reference/v3.0/updateCampaign), [campaign drafts](https://developer.spotify.com/documentation/ads-api/reference/v3.0/createCampaignDraft), [ad sets](https://developer.spotify.com/documentation/ads-api/reference/v3.0/getAdSetById), [ad set updates](https://developer.spotify.com/documentation/ads-api/reference/v3.0/updateAdSet), [reports](https://developer.spotify.com/documentation/ads-api/reference/v3.0/getAggregateReport) and [metrics](https://developer.spotify.com/documentation/ads-api/guides#metrics-glossary).

Measurement and credentials were checked on 2026-11-05 against Spotify's [v3 OpenAPI](https://developer.spotify.com/reference/ads-api/v3/api.yaml).

<!-- /accordion -->
