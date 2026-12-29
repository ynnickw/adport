# Adport for Google Antigravity

Review ad performance, audit campaign settings and preview changes with the accounts you enable in Adport Cloud. This plugin contains an MCP connection and the Adport skill. It runs no local scripts or background hooks.

## Connect

1. Sign in at [Adport Cloud](https://app.adport.dev) and enable the advertising accounts you want to use with agents.
2. From a checkout of this repository, run `agy plugin install ./integrations/assistants/antigravity` and open a fresh session.
3. Authorize the hosted server in your browser. Adport uses OAuth with dynamic registration. Keep provider secrets out of prompts and plugin files.
4. Ask "List my connected ad accounts" or "Compare spend for the last two full weeks." If the list is empty, check your active workspace and account access.

## Permissions

Adport receives the arguments for the tools you invoke and returns results from connected providers. Read access depends on the workspace and provider permissions. For writes, review the account, proposed change and budget impact before explicitly approving a pending operation. Some actions may spend money or delete assets. Use a read-only grant for reporting.

Remove the plugin with `agy plugin uninstall adport`. Manage account access in Adport Cloud.

[Privacy](https://adport.dev/privacy) · [Terms](https://adport.dev/terms) · [Support](https://adport.dev/support)
