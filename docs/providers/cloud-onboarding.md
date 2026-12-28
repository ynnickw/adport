# Set up platform sign-in

Connect your own hosted Adport installation to ad and analytics platforms: which app to register, which callback to enter and which environment variables to set.

> [!IMPORTANT]
> Creating an app is not the same as approval. Turn a platform on only after it has approved your app for the advertisers who will use it.

## Before you start

1. **Set `ADPORT_CLOUD_BASE_URL`** to the public address of your installation. The callbacks below use Adport's own address, `https://app.adport.dev`. Replace it with yours.
2. **Apply the database migrations.** The provider-expansion, Google Tag Manager and OpenAI migrations must be in place before you connect those platforms.
3. **Store all secrets** as server-only environment variables. Never put them in Git or in a `NEXT_PUBLIC_*` variable.
4. **Copy the variable names** from [`apps/cloud/.env.example`](../../apps/cloud/.env.example). It also lists Google Ads, Meta, TikTok, Microsoft, Reddit and Apple.

Every callback has the form `/api/oauth/<provider>/callback`. The path `/api/auth/<provider>/callback` does **not** work.

## Snapchat, Spotify, Pinterest and LinkedIn

Register the exact callback in the platform's developer portal:

| Platform | Callback | Prefix |
| --- | --- | --- |
| Snapchat | `https://app.adport.dev/api/oauth/snapchat/callback` | `SNAPCHAT` |
| Spotify | `https://app.adport.dev/api/oauth/spotify/callback` | `SPOTIFY` |
| Pinterest | `https://app.adport.dev/api/oauth/pinterest/callback` | `PINTEREST` |
| LinkedIn | `https://app.adport.dev/api/oauth/linkedin/callback` | `LINKEDIN` |

Then set three variables for each prefix:

| Variable | Value |
| --- | --- |
| `<PREFIX>_CLIENT_ID` | The app's client ID |
| `<PREFIX>_CLIENT_SECRET` | The app's client secret |
| `<PREFIX>_OAUTH_ENABLED` | `false` by default. Set `true` after you have checked the approval and access level |

## X

X uses OAuth 1.0a, so its variables have other names. The app needs approval for the Ads API.

1. **Register the callback** `https://app.adport.dev/api/oauth/x/callback`.
2. **Set `X_CONSUMER_KEY` and `X_CONSUMER_SECRET`.**
3. **Set `X_OAUTH_ENABLED=true`** when the rollout is authorized. The default is `false`.

Never ask users to paste platform credentials into a chat.

## Google Tag Manager

Google Tag Manager uses the same Google client as Google Ads, but each project gets a separate, encrypted grant.

1. **Enable the Tag Manager API** in your Google Cloud project.
2. **Register the callback** `https://app.adport.dev/api/oauth/gtm/callback`.
3. **Add the three scopes** listed in [the Google verification runbook](../maintainers/google-oauth-verification.md).
4. **Apply the Google Tag Manager migration** before anyone connects.

Project owners and admins then connect it under **Accounts → Analytics & tracking**. See [Google Tag Manager](google-tag-manager.md) for users.

## Google Analytics 4 and Search Console

Both are read-only and get separate grants, `ga4` and `gsc`.

1. **Enable three APIs** in the Google Cloud project: Google Analytics Admin API, Google Analytics Data API and Google Search Console API.
2. **Create a web OAuth client** only for analytics, with **Use this client for an AI-powered agent** enabled. Keep Google API work done by people on another client, as [Google's guidance](https://support.google.com/cloud/answer/15549257#agentic-client) describes.
3. **Register both callbacks:**
   - `https://app.adport.dev/api/oauth/ga4/callback`
   - `https://app.adport.dev/api/oauth/gsc/callback`
4. **Set the variables** below.
5. **Publish the Google app** for external users before customers connect their properties.

| Variable | Value |
| --- | --- |
| `GOOGLE_ANALYTICS_CLIENT_ID`, `GOOGLE_ANALYTICS_CLIENT_SECRET` | Set both. If both are missing, a self-hosted installation can use its Google Ads app. Only one of them is rejected |

Both connections appear for every project as soon as the app is set. Google's approval of Adport's app does not transfer to yours: until Google has verified your own app, people see a warning when they connect GA4.

## eBay

### Create the app

1. **Set the variables** `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `EBAY_RU_NAME` and `EBAY_ENVIRONMENT`.
2. **Set the RuName's Auth Accepted URL** to `<ADPORT_CLOUD_BASE_URL>/api/oauth/ebay/callback`.
3. **Register account deletion** as described next. eBay does not activate a Production keyset without it.
4. **Set `EBAY_OAUTH_ENABLED=true`.** eBay also follows the [test rollout list](#limit-a-test-rollout).

### Register marketplace account deletion

1. **Create a verification token** of 32 to 80 characters: letters, digits, `_` and `-`.
2. **Set it** as `EBAY_DELETION_VERIFICATION_TOKEN` and deploy.
3. **Open Application Keys → Notifications** for the keyset in eBay's developer portal (the **Alerts & Notifications** page).
4. **Select Marketplace Account Deletion** and save an alert email.
5. **Enter the endpoint** `<ADPORT_CLOUD_BASE_URL>/api/ebay/account-deletion` without a trailing slash. Any difference makes the check fail, because eBay includes the address in it.
6. **Enter the verification token** from step 1 and save. eBay checks the endpoint right away.
7. **Choose Send Test Notification.** A signed test notice for an unknown seller is answered with `204`.

## Other platforms

| Platform | What an operator does |
| --- | --- |
| OpenAI Ads | Apply the OpenAI connection migration. Users enter their own API key |
| Gravity | Nothing to register. See [Gravity](gravity.md) |
| Matomo | Optional: preset OAuth clients for each Matomo address in `MATOMO_OAUTH_APPLICATIONS`. See [Matomo](matomo.md) |
| PostHog | Apply the PostHog migration, then set `POSTHOG_OAUTH_ENABLED=true` |

## Limit a test rollout

`ADPORT_PROVIDER_TEST_ORGANIZATION_IDS` limits who can use Snapchat, Spotify, Pinterest, LinkedIn, X and eBay. It covers sign-in, callbacks and tool calls.

| Value | Effect |
| --- | --- |
| IDs separated by commas | Only these organization UUIDs |
| Empty | Nobody |
| Not set | No restriction |

## What happens after sign-in

- **Accounts:** the user chooses which of the accounts found are added to the project. See [account selection](../cloud/account-selection.md). Plan limits are checked separately from tokens.
- **Assistants** can use only enabled accounts, for reading and for changes.
- **LinkedIn** may not grant a refresh token. Users with only an access token must sign in again when it expires.
- **Disconnecting Snapchat, Spotify, Pinterest or LinkedIn** deletes the credential from Adport only. The user must also remove the access in the platform's settings, and Adport says so.
- **Disconnecting X** also ends the access at X, unless another connection may use the same login. X tokens do not expire on their own. See [disconnecting and deleting](../cloud/deployment-model.md#disconnecting-and-deleting).

## Technical details

<!-- accordion -->

### How grants are stored

- **Callbacks** use a one-time state and check again that the user is an administrator of the organization.
- **Token refresh** locks the current encrypted row, and checks the organization, the connection and the previous grant. It replaces only the token fields and rejects an outdated grant.
- **Enabled accounts** are stored apart from credentials, so a token refresh cannot change them.
- **LinkedIn** expiry times are stored in milliseconds.
- **The provider-expansion migration** extends the allowed platforms for connections, encrypted grants, OAuth transactions and ad accounts. It does not change access policies or database grants.

### How X sign-in works

1. The start route asks X for a temporary token with the exact callback and checks `oauth_callback_confirmed=true`.
2. Adport stores the token's hash and its encrypted secret, bound to the user's organization.
3. The browser gets only the temporary token and opens X's `oauth/authorize` page.
4. The callback uses `oauth_token` and `oauth_verifier` once, checks administrator access again, then stores the grant.

X does not use OAuth 2.0 scopes, bearer tokens or an added state parameter. Disconnecting calls X's OAuth 1.0a invalidation endpoint and needs an answer that confirms the same token, or that says the token no longer works. See X's [three-legged flow](https://docs.x.com/fundamentals/authentication/oauth-1-0a/obtaining-user-access-tokens) and [authentication reference](https://docs.x.com/fundamentals/authentication/api-reference).

### How Google sign-in works

GA4 requests only `https://www.googleapis.com/auth/analytics.readonly`, and Search Console only `https://www.googleapis.com/auth/webmasters.readonly`. Sign-in uses state, PKCE and a one-time transaction, and checks that the user granted the scope. Disconnecting removes the local grant. Users revoke access in their Google account.

### How eBay connections are stored

The vault stores the seller's refresh token. Beside it, Adport keeps a SHA-256 digest of the seller's permanent eBay user ID, read once from Identity `getUser`. If the grant cannot read the user ID, the connection fails.

Connections made before the identity scope existed have no digest and cannot be matched to deletion notices. Reconnect them. eBay documents no way to revoke a grant, so disconnecting links to the seller's eBay account settings.

### How eBay deletion notices are checked

When you save the endpoint, eBay sends `GET ?challenge_code=…`. Adport answers with `{"challengeResponse": sha256_hex(challengeCode + verificationToken + endpoint)}`.

`POST /api/ebay/account-deletion` needs no session. For each notice, Adport:

1. **Reads the `X-EBAY-SIGNATURE` header,** base64 JSON with `kid` and `signature`.
2. **Gets the public key** with `getPublicKey` (`/commerce/notification/v1/public_key/{kid}`), using a client credentials token with the scope `https://api.ebay.com/oauth/api_scope`. The host is `api.ebay.com`, or `api.sandbox.ebay.com` when `EBAY_ENVIRONMENT=sandbox`.
3. **Keeps the key** by `kid` for one hour.
4. **Checks the ECDSA signature** of the JSON payload with the digest eBay names, SHA-1 today.

| Result | Answer |
| --- | --- |
| Signature is invalid or `kid` is unknown | `412` |
| `MARKETPLACE_ACCOUNT_DELETION` for a connected seller | Deletes every matching connection |
| Seller is not connected, or another topic | `204`, nothing changes. This is nearly every notice, because eBay sends all deletions to every app |
| Key cannot be fetched or the database fails | `503` or `500`. eBay sends the notice again |

A match compares the stored digest with `notification.data.userId`, and includes sign-ins that were not saved yet. Each deletion works like a disconnect. It is recorded as a `revoked` audit event (tool `ebay_account_deletion`) with only the eBay notification ID.

Adport never logs the notice, user identifiers or tokens.

### eBay references

[Marketplace account deletion](https://developer.ebay.com/marketplace-account-deletion), [Notification API contract](https://developer.ebay.com/api-docs/master/commerce/notification/openapi/3/commerce_notification_v1_oas3.json), [Event Notification SDK (Java)](https://github.com/eBay/event-notification-java-sdk) for the signature algorithm, and [Identity API contract](https://developer.ebay.com/api-docs/master/commerce/identity/openapi/3/commerce_identity_v1_oas3.json) (`apiz` hosts).

### What was tested

For Snapchat, Spotify, Pinterest, LinkedIn and X, automated tests cover token exchange, redirects, state, scopes, rollout limits, errors without secrets, disabled accounts and outdated grants.

These tests are not proof of platform approval, of a live sign-in, or of a production migration. The dashboard was not checked with them either.

### MCP connections

Assistants connect through the [stateless HTTP endpoint](mcp-http.md).

<!-- /accordion -->
