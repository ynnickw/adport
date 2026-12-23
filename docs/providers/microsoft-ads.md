# Microsoft Ads

Report on your Bing campaigns, plan keywords and prepare changes from your assistant. You approve every change before it reaches Microsoft Advertising.

## Connect

<!-- tabs -->

### Adport Cloud

1. **Open Accounts → Ad platforms** in your project and choose Microsoft Advertising.
2. **Sign in with Microsoft.** Use a login that can open the ad account.
3. **Choose the ad account** by its numeric ID, save, and allow your assistant to use it. A manager login can see several advertisers, so check that you select the right one.

### Command line

You need your own Entra application and a Microsoft Advertising developer token.

1. **Register an Entra application** that supports the types of Microsoft account you use.
2. **Add the platform "Public client/native (mobile & desktop)"** with the redirect URI `http://localhost`. Do not create a client secret.
3. **Get a developer token** in the developer settings of Microsoft Advertising. Use the production token for real accounts. The sandbox has a universal token.
4. **Check your access.** The Microsoft login must have accepted access to the manager or advertiser account.
5. **Connect,** choose sandbox or production, and sign in:

   ```sh
   adport connect microsoft
   ```

> [!NOTE]
> Microsoft may show an "unverified publisher" notice or ask for an administrator's consent, because the application is your own. This depends on your application and your company's policy.

<!-- /tabs -->

Bing Ads is the former name of Microsoft Advertising. The connection is the same.

## Try it

```prompt
Show Microsoft Advertising campaign performance for the last seven days.
```

```prompt
Compare Microsoft and Google search campaign spend. Keep currencies and attribution differences separate.
```

```prompt
Preview pausing the Microsoft campaign I name. Do not apply it.
```

## What you can do

| Area | Read | Change after approval |
| --- | --- | --- |
| [Campaigns, ad groups and ads](microsoft.md) | Status, bids, budgets, ad copy | Status, budget, bids, ad groups, responsive search ads |
| [Images and extensions](microsoft.md#images) | Image library, sitelinks, callouts, snippets | Uploads, extensions and where they are used |
| [Keywords](microsoft.md#plan-keywords) | Ideas, search volume, weekly estimates | Keywords, bids, negative keywords |
| [Shared budgets](microsoft.md#shared-daily-budgets) and [experiments](microsoft.md#experiments) | Members, amounts, status | Create, change, attach, end |
| [Targeting](microsoft-general-targeting.md) | Location, schedule, device, age, gender | The same |
| [Audiences](microsoft-audiences.md) | Audiences and where they are used | Customer lists, remarketing lists, audience targeting |
| [Conversion goals](microsoft-conversions.md) and [offline conversions](microsoft-offline-conversions.md) | Goals, tags, upload results | Goals, tags, imports and corrections |
| [Change history](microsoft-change-history.md) | Who changed what, when and with which tool | |

## Reports

The shared report covers the account, campaign, ad group and ad level. Two tools go deeper:

| Tool | What it does |
| --- | --- |
| `microsoft_keyword_report` | Results by keyword |
| `microsoft_search_term_report` | Results by search term |

Both return Microsoft's own fields as text. A value that Microsoft leaves empty or hides stays empty.

## Before you rely on it

- **Reports take time.** Microsoft creates them in the background, so an answer can take longer than on other platforms.
- **A working sign-in is not full access.** It does not prove that billing or advertiser verification is complete, or that your login may make every change.
- **If a tool is missing,** choose **Full** under **Tool access**. New connections start with a smaller set. See [connect an assistant](../connect-an-assistant.md#if-the-connection-fails).
- **Previews are made by Adport.** Microsoft has no test mode for these changes. Adport reads the current settings and shows what it would send, but Microsoft can still reject it.

## Technical details

<!-- accordion -->

### Sign-in and tokens

The command line uses a PKCE sign-in without a client secret. Microsoft replaces the refresh token after use, and Adport saves the new one on your machine. A token can expire after a long time without use. Run `adport connect microsoft` again in that case.

Adport Cloud signs in through an Entra application that Adport owns, with its own publisher verification.

### What is not covered

The tools use Microsoft's Campaign Management REST API, version 13. They do not cover all of it. These need separate work:

- Shared negative keyword lists.
- More extension formats, specialized targeting, conversion formats and audience workflows.
- Performance planners and recommendations.

Your account's eligibility and your login's permissions still apply. See the [Microsoft Advertising API documentation](https://learn.microsoft.com/en-us/advertising/guides/?view=bingads-13).

### Direct API tools

`microsoft_api_read`, `microsoft_api_create`, `microsoft_api_update` and `microsoft_api_delete` are for advanced local use and are not offered in Adport Cloud. See [native API tools](../native-api-tools.md).

- **With paused creation on,** new campaigns, ad groups, ads and keywords are sent with `Status: "Paused"`, even if you leave the status out. Each request must contain a list of objects.
- **These tools reject** shared budgets, audience targeting, `TargetSetting` replacements, general targeting and experiments. Use the dedicated tools, which check more.

<!-- /accordion -->
