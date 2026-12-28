# Troubleshooting

Find the problem you see, then follow the steps.

> [!TIP]
> On the command line, start with `adport doctor`. It checks every connection.

## Accounts and connections

### The assistant sees no ad accounts

1. **Check the project.** Your assistant only reaches the projects you chose during sign-in.
2. **Open Accounts → Ad accounts** and enable the accounts you need.
3. **Ask again.** The assistant can list the accounts it may use.

### An ad account is missing from the list

Adport lists the accounts your login can reach. Check in the ad platform that this user has access. If you manage clients through a manager account, check that you signed in with the right login, then connect again.

### A connection stopped working

Platforms end a sign-in when it expires, when a password changes or when someone removes the app. Connect the platform again under **Accounts → Ad platforms**, or run `adport connect` for it.

Connecting again does not help if the message says to try again later or to check your platform app. In the first case, wait a few minutes. In the second, correct the client ID and client secret of your own app.

### The sign-in window closed too early

Remove the Adport server from your assistant and add it again. See [Connect an assistant](connect-an-assistant.md).

## Tools

### A tool is missing

New connections start with the Standard profile, which leaves out special tools.

1. **Choose a larger profile.** Open **AI assistants → Tool access** and choose **Full**, or start the local server with `--profile full`.
2. **Refresh the tools** in your assistant, or start a new chat.

If a tool is still missing, check the platform's guide. It lists what is possible and which permissions are needed.

### The assistant cannot change anything

- **Reporting profile:** it only contains tools that read. Choose **Standard** or **Full**.
- **Viewer role:** viewers cannot change ads. An admin can change the [role](projects-and-roles.md#roles).
- **Protected account:** your [limits](approving-changes.md#the-default-limits) can block all changes to an account.

## Reports

### Numbers differ from the ad platform

Check these in order:

1. **Dates and time zone:** Adport's presets use the current date in UTC. On eBay, Reddit, Snapchat and X they use the date in the account's time zone.
2. **Conversions:** compare the same conversion action and attribution window.
3. **Recent days:** platforms add late conversions for some days.
4. **Currency:** each account reports in its own currency.

[Report metrics](reporting-semantics.md) explains each point.

### A report is empty

An empty report can be correct, if the account has no campaigns or no data in that period. Try a longer period. Then check in the ad platform that billing and account verification are complete.

### A metric is missing

A missing metric means that the platform did not provide it. It does not mean zero.

## Changes

### The approval was rejected

- **Expired:** a preview is valid for 15 minutes by default.
- **Changed:** the second request must match the preview exactly.
- **Over a limit:** the message names the rule, such as the largest budget change.

Ask for a new preview. See [Approve changes](approving-changes.md).

### The result of a change is unclear

> [!WARNING]
> Do not repeat the request right away. The platform may have accepted the change even though the answer did not arrive.

Check the campaign in the ad platform and in **Approvals → History**. Ask for a new preview only if the change is missing.

## Get help

- **Adport Cloud:** [contact support](https://www.adport.dev/support).
- **Questions and ideas:** [GitHub Discussions](https://github.com/ynnickw/adport/discussions).
- **Bugs:** [open an issue](https://github.com/ynnickw/adport/issues/new/choose). Leave out credentials and account data.
- **Security problems:** [report them privately](../SECURITY.md).
