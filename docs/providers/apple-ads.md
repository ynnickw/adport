# Apple Ads

See what Apple Ads costs per download, find new keywords and prepare changes from your assistant. You approve every change before it reaches your account.

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Ad platforms** in your project and choose Apple Ads.
2. **Sign in with Apple** in your browser and allow access.
3. **Choose the accounts** your assistant may use, then save.

You never give Adport Cloud a private key.

You can use the same Apple login in several projects. Apple keeps only the newest sign-in, so Adport passes it on to the other projects you manage.

### Command line

You need an API user in Apple Ads and your own key pair.

1. **Create or invite an API user** in the account settings of Apple Ads. Give it the role you need.
2. **Create a key pair** on your computer:

   ```sh
   openssl ecparam -genkey -name prime256v1 -noout -out private-key.pem
   openssl ec -in private-key.pem -pubout -out public-key.pem
   ```

3. **Upload `public-key.pem`** in Apple Ads. Note the client ID, team ID and key ID that Apple shows.
4. **Connect.** Enter the three IDs and the path to `private-key.pem`:

   ```sh
   adport connect apple
   ```

> [!WARNING]
> Keep `private-key.pem` on your computer. Do not upload it, commit it to Git or paste it into a chat.

<!-- /tabs -->

## Try it

```prompt
Summarize Apple Ads spend and installs by campaign for the last seven days.
```

```prompt
Suggest new Apple Ads keywords for my app. Leave out the ones I already use.
```

```prompt
Preview a 10% lower daily budget for the Apple Ads campaign I name. Do not apply it yet.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| [Campaigns and ad groups](apple-campaign-setup.md) | Status, bids, budgets, targeting | New campaigns and ad groups, status, bids, budgets, names, dates, targeting |
| [Keywords](apple-campaign-setup.md#keywords) | Keywords, search terms, suggestions, popularity | Keywords, negative keywords, bids, Search Match |
| [Ads](apple-campaign-setup.md#ads-and-product-pages) | Ads, creatives, custom product pages | New ads, names, status |
| [Reports](apple-campaign-setup.md#reports-and-research) | Results, impression share, change history | Not needed |
| Recommendations | Budget and target CPA ideas from Apple | Apply or dismiss them |

Apple Ads was called Apple Search Ads. This connection manages ads only, not App Store Connect, reviews or subscriptions.

## What to know about reports

- **Conversions are installs.** Apple reports no revenue, so return on ad spend is not available. Apple Maps campaigns have no installs: their conversions stay empty, and so do those of an account total that includes them.
- **Days follow the reporting time zone** of the ad account.
- **Clicks are taps**, as Apple calls them.
- **Missing values stay empty.** Apple can withhold numbers, and Adport does not fill them in.
- **Long results** can be cut off. They are then marked as truncated.

## Technical details

<!-- accordion -->

### Previews

Apple has no way to test a change before it is made. The preview is a comparison made by Adport, and Apple can still reject the change when you approve it.

### Command-line sign-in

Adport signs short-lived ES256 tokens on your computer and exchanges them for Apple access tokens with the `searchadsorg` scope. The private key is an EC key of type `prime256v1`.

### API version

Adport uses Apple's Ads Platform API v1. Apple retires the older Campaign Management API v5 on 2027-01-26. This matters if you also run your own scripts on v5. On the command line, the [native API tools](../native-api-tools.md) reach objects that have no dedicated tool.

<!-- /accordion -->
