# Quick start

There are two ways to start. Adport Cloud connects your ad accounts through sign-in and gives your assistant a hosted server. The open-source CLI runs on your own machine with your own platform credentials.

| | Adport Cloud | CLI on your machine |
| --- | --- | --- |
| Best for | Marketers, teams and agencies | Developers and self-hosters |
| You need | A login for each ad platform | Node.js 22.13 or newer and your own platform API access |
| Cost | Free for 2 ad accounts | Free and open source |

## Start with Adport Cloud

1. [Create a free account](https://app.adport.dev/login?mode=signup). You do not need a card.
2. **Connect a platform.** Choose a platform and sign in to it. Adport then lists the ad accounts your login can reach.
3. **Enable the accounts** your assistant may use. Accounts you leave off stay out of reach.
4. **Connect your assistant.** Follow the steps for [ChatGPT, Claude, Cursor or another client](connect-an-assistant.md).
5. Ask a first question that only reads data:

```text
List my ad accounts with their IDs and currencies. Then show spend, clicks
and conversions by campaign for the last 7 days. Keep currencies separate
and make no changes.
```

Compare one number with the platform's own dashboard before you rely on a report. Attribution settings and time zones can explain a difference. See [reporting semantics](reporting-semantics.md).

## Start with the CLI

Install Adport and look around. This works without an ad account.

```sh
npm install -g adport
adport --version
adport tools list
adport policy
```

Connect a platform and run a report. Google Ads is the example here. The [provider guide](providers.md) lists what each platform needs.

```sh
adport connect google
adport doctor
adport accounts --provider google
adport report --provider google --metrics spend,clicks,conversions,roas --range last_7_days
```

Then give your assistant access to the local server. For Claude Code, this command only exposes reporting tools:

```sh
claude mcp add adport -- adport mcp --profile reporting
```

## Make a first change

Ask for a preview before you ask for a change:

```text
Preview pausing campaign <name>. Show me the status before and after,
and wait for my approval.
```

Nothing changes until the preview is approved. [Preview and approve changes](approving-changes.md) explains what is checked and what to do if a result is unclear.
