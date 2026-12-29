# Connect an AI assistant

Adport works with any assistant that supports the Model Context Protocol (MCP). Use the hosted server with Adport Cloud, or the local server that comes with the command line.

## Connect to Adport Cloud

The address is the same for every client:

```text
https://app.adport.dev/mcp
```

You sign in through your browser. During sign-in, choose the organizations or projects the assistant may use.

<!-- tabs -->

### ChatGPT

1. **Install the app.** Open the [Adport app for ChatGPT](https://chatgpt.com/plugins/plugin_asdk_app_6ac8e34c80f88191ab5020c82b00e652) and sign in to Adport.
2. **Use it in a chat.** Type `@` in a new chat and select Adport.

To add the server yourself, open **Plugins**, choose **+**, then **Add custom MCP server**. Name it Adport, paste the address and choose OAuth.

### Claude

1. **Install the plugin.** Open the [Adport plugin for Claude](https://claude.ai/plugins/id/99f7efba-b360-4b90-828f-f66eea23771b%40anthropic-plugin-directory) and sign in to Adport.
2. **Use it in a chat.** Open **+ → Connectors** and enable Adport.

To add the server yourself, open **Customize → Connectors**, choose **+ Add**, then **Add custom connector**. Name it Adport and paste the address.

### Claude Code

1. **Add the server:**

   ```sh
   claude mcp add --transport http --scope user adport https://app.adport.dev/mcp
   ```

2. **Sign in.** Open Claude Code, run `/mcp`, select Adport and complete the sign-in.

For a first audit, install the optional [Ads Autopilot skill](https://github.com/ynnickw/ads-autopilot) and ask Claude to review one campaign in watch mode. It will report findings without changing the campaign.

### Codex

1. **Add the server:**

   ```sh
   codex mcp add adport --url https://app.adport.dev/mcp
   ```

2. **Sign in** in the browser when Codex asks for it.

### Cursor

1. **Add this** to your MCP configuration:

   ```json
   {
     "mcpServers": {
       "adport": { "url": "https://app.adport.dev/mcp" }
     }
   }
   ```

2. **Sign in** from Cursor's MCP settings.

### Google Antigravity

Follow the [Antigravity plugin guide](../integrations/assistants/antigravity/README.md).

### Any other client

Add a remote MCP server with the address above. Choose Streamable HTTP and OAuth.

If the client does not support OAuth, an admin can create an API key under **Advanced** on the **AI assistants** page.

<!-- /tabs -->

You can end the access at any time under **AI assistants** in Adport.

## Use the local server

The local server needs no Adport account and keeps credentials on your machine. Install the [command line](quick-start.md#command-line) and [connect a platform](providers.md) first.

<!-- tabs -->

### Local server in Claude Code

```sh
claude mcp add adport -- adport mcp
```

### Local server in other clients

For clients that support stdio:

```json
{
  "mcpServers": {
    "adport": { "command": "adport", "args": ["mcp"] }
  }
}
```

<!-- /tabs -->

## Prevent changes

| You want | Do this |
| --- | --- |
| An assistant that only reads, in Adport Cloud | Open **AI assistants → Tool access** and choose **Reporting** |
| An assistant that only reads, on your machine | Start the server with `--profile reporting` |
| A person who can never change ads | Give them the [viewer role](projects-and-roles.md) |

New connections start with **Standard**. It includes tools that change ads, and each change needs a [preview and approval](approving-changes.md). [Key concepts](concepts.md#tool-profiles) compares the profiles.

## If the connection fails

- **The assistant sees no accounts.** Enable them under **Accounts** in the right project.
- **The sign-in window closed too early.** Remove the server from the client and add it again.
- **A tool is missing.** Choose **Full** under **Tool access**, or start the local server with `--profile full`. Then refresh the tools in your assistant.
- **Local connections fail.** Run `adport doctor` to check the credentials for every platform.

[Troubleshooting](troubleshooting.md) covers more cases.
