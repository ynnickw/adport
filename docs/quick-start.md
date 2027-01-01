# Quick start

Connect an ad account, connect your assistant and ask a first question. Use Adport Cloud, or run the open-source command line on your own machine.

## Choose how to run it

| | Adport Cloud | Command line |
| --- | --- | --- |
| Best for | Marketers, teams and agencies | Developers and self-hosters |
| You need | A login for each ad platform | Node.js 22.13 or newer and your own platform API access |
| Cost | Free for 2 ad accounts | Free and open source |

## Set it up

<!-- tabs -->

### Adport Cloud

1. **Create an account.** [Sign up for free](https://app.adport.dev/login?mode=signup). You do not need a card.
2. **Connect a platform.** Choose a platform and sign in to it. Adport then lists the ad accounts your login can reach.
3. **Enable the accounts** your assistant may use. Accounts you leave off stay out of reach.
4. **Connect your assistant.** Follow the steps for [ChatGPT, Claude, Cursor or another client](connect-an-assistant.md).

### Command line

1. **Install Adport** and look around. This works without an ad account.

   ```sh
   npm install -g adport
   adport tools list
   ```

2. **Connect a platform.** Google Ads is the example here. The [platform guides](providers.md) list what each one needs.

   ```sh
   adport connect google
   adport doctor
   ```

3. **Run a report:**

   ```sh
   adport accounts --provider google
   adport report --provider google --metrics spend,clicks,conversions,roas --range last_7_days
   ```

4. **Connect your assistant** to the local server. For Claude Code, this command only offers reporting tools:

   ```sh
   claude mcp add adport -- adport mcp --profile reporting
   ```

<!-- /tabs -->

## Ask a first question

Start with a question that only reads data:

```prompt
List my ad accounts with their IDs and currencies. Then show spend, clicks and conversions by campaign for the last 7 days. Keep currencies separate and make no changes.
```

> [!TIP]
> Compare one number with the platform's own dashboard before you rely on a report. Attribution settings and time zones can explain a difference.

## Make a first change

Ask for a preview before you ask for a change. If you started the local server with `--profile reporting`, start it without that option first.

```prompt
Preview pausing the campaign I name. Show me the status before and after, and wait for my approval.
```

A preview alone changes nothing. A permitted assistant can send both requests. To require human review in Cloud, [turn on dashboard approval](approving-changes.md#approve-only-in-adport).

## Next steps

<!-- cards -->
- [Approve changes](approving-changes.md): See what is checked before an ad changes, and set limits.
- [Your platforms](providers.md): Connect the next platform and see what an assistant can do there.
- [Report metrics](reporting-semantics.md): Compare currencies, dates and conversions correctly.
- [Projects and roles](projects-and-roles.md): Separate clients and decide who can change ads.
<!-- /cards -->
