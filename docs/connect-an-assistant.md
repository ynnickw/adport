# Connect an AI assistant

Adport works with any assistant that supports the Model Context Protocol (MCP). Use the hosted server with Adport Cloud, or the local server that comes with the CLI.

The hosted address is the same for every client:

```text
https://app.adport.dev/mcp
```

You sign in through your browser. During sign-in, choose the organizations or projects the assistant may use. You can revoke the connection later under **AI assistants**.

## ChatGPT

Install the [Adport app for ChatGPT](https://chatgpt.com/plugins/plugin_asdk_app_6ac8e34c80f88191ab5020c82b00e652) and sign in to Adport. In a new chat, type `@` and select Adport.

To add the server yourself, open **Plugins**, choose **+**, then **Add custom MCP server**. Name it Adport, paste the address and choose OAuth.

## Claude

Install the [Adport plugin for Claude](https://claude.ai/plugins/id/99f7efba-b360-4b90-828f-f66eea23771b%40anthropic-plugin-directory) and sign in to Adport.

To add the server yourself, open **Customize → Connectors**, choose **+ Add**, then **Add custom connector**. Name it Adport and paste the address. In a conversation, open **+ → Connectors** and enable Adport.

## Claude Code

```sh
claude mcp add --transport http --scope user adport https://app.adport.dev/mcp
```

Open Claude Code, run `/mcp`, select Adport and complete the sign-in.

## Codex

```sh
codex mcp add adport --url https://app.adport.dev/mcp
```

Complete the browser sign-in when Codex asks for it.

## Cursor

Add this to your MCP configuration, then complete the sign-in from Cursor's MCP settings:

```json
{
  "mcpServers": {
    "adport": { "url": "https://app.adport.dev/mcp" }
  }
}
```

## Google Antigravity

Follow the [Antigravity plugin guide](../plugins/antigravity/README.md).

## Any other client

Add a remote MCP server with the address above. Choose Streamable HTTP and OAuth. If the client does not support OAuth, an admin can create an API key under **Advanced** on the **AI assistants** page.

## Use the local server

Install the CLI and [connect a platform](providers.md) first. The local server uses stdio, needs no Adport account and keeps credentials on your machine.

```sh
claude mcp add adport -- adport mcp
```

For other clients that support stdio:

```json
{
  "mcpServers": {
    "adport": { "command": "adport", "args": ["mcp"] }
  }
}
```

## Prevent changes

- **Local server:** start it with `--profile reporting`. The write tools are then not offered to the assistant.
- **Adport Cloud:** open **AI assistants → Tool access** and choose **Reporting**. This profile only contains tools that read data. New connections start with **Standard**.
- **For a person who must never change ads:** give them the viewer role. See [projects and roles](projects-and-roles.md).

## If the connection fails

- **The assistant sees no accounts.** Enable them under **Accounts** in the right project.
- **The sign-in window closed too early.** Remove the server from the client and add it again.
- **A tool is missing.** Both servers start with the standard profile. Choose **Full** under **Tool access**, or use `--profile full` locally. Refresh the tools in your assistant afterwards.
- **Local connections fail.** Run `adport doctor` to check the credentials for every platform.
