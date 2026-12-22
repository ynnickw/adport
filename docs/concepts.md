# Key concepts

These are the words you meet in Adport and in the rest of the documentation.

## How it fits together

1. **You connect an ad platform.** Adport lists the ad accounts your login can reach.
2. **You choose the accounts** a project may use.
3. **You connect an assistant.** It gets tools to read reports and prepare changes.
4. **You ask.** Reports come back directly. Changes come back as a preview that you approve.

## Accounts and access

| Term | What it means |
| --- | --- |
| Organization | Your company or agency in Adport Cloud |
| Project | One brand, client, department or region. It has its own connections, limits, approvals and history |
| Connection | Your sign-in or credentials for one ad platform |
| Enabled account | An ad account that a project may use. All others stay out of reach |
| Role | What a person may do: owner, admin, member or viewer |

[Projects and roles](projects-and-roles.md) has the details. The command line has no organizations or projects. It uses the credentials on your machine.

## Tools

An assistant works with Adport through tools. A tool does one thing, such as running a report or changing a budget. Your assistant picks the tools, so you do not need to know their names.

### Tool profiles

A profile decides which tools an assistant gets.

| Profile | What it contains |
| --- | --- |
| Reporting | Tools that read data. Nothing can be changed |
| Standard | Reports and the common changes to campaigns, ads and media. This is the default |
| Full | Also the special tools, such as audiences, catalogs, experiments and conversions |

In Adport Cloud, choose it under **AI assistants → Tool access**. For the local server, use `--profile`.

## Changes

| Term | What it means |
| --- | --- |
| Preview | The result of the first request: the old value, the new value and anything Adport adjusted |
| Approval | The second, identical request. It applies the preview once |
| Limits | Your rules for changes, such as the largest budget increase |
| History | The record of previews, changes and rejected requests |

[Approve changes](approving-changes.md) shows how this works, step by step.

## Reports

- **Micros:** some tools return money in millionths. One million micros is one unit of the account's currency. The shared reports use normal amounts.
- **Attribution:** each platform decides which conversions it counts. Two platforms can count the same sale. See [Report metrics](reporting-semantics.md).
- **Finding:** something the audit noticed, such as a campaign with spend and no conversions. An audit never changes an ad.
