# Self-host Adport

You can run the open-source CLI and Model Context Protocol (MCP) server on infrastructure you control. You do not need an Adport Cloud account, a database or a hosted OAuth broker for this installation.

## Install the CLI and MCP server

Use Node.js 22.13 or later. Node.js 22 and 24 are tested in CI.

```sh
npm install -g adport
adport --version
adport doctor
```

This installs the CLI and its local MCP server from the same release. Follow [provider connections](providers.md) to obtain your provider application credentials and authorization. For example:

```sh
adport connect google
adport accounts --provider google
adport report --provider google --metrics spend,clicks,conversions --range last_7_days
```

The provider controls access to its API; some providers require application review or advertiser authorization. Adport does not grant or proxy its hosted application credentials to local installations.

## Connect your agent

Use the [stdio MCP setup](../README.md#connect-an-ai-agent) for your compatible client. To start with a narrower tool surface, the CLI also supports:

```sh
adport mcp --profile reporting
```

Run this through the MCP client rather than as a public HTTP service. The standalone server uses stdio, not hosted HTTP or Cloud OAuth.

## Manage local data

- The default state directory is `${ADPORT_HOME:-~/.config/adport}`. Set the same `ADPORT_HOME` for the CLI and MCP process when using a separate installation profile.
- Credentials are stored locally in `credentials.json` with file mode `0600` or supplied through the environment. Keep this directory and any backups accessible only to the operator.
- Review safeguards in `policy.yaml` with `adport policy`. See [write safety](write-safety.md) for pending approvals, budget caps and protected accounts.
- Audit records and findings remain local. The local tools contain no telemetry. Plan your own backup and retention strategy.
- Update with `npm install -g adport@latest`, or install an explicit version from [GitHub Releases](https://github.com/ynnickw/adport/releases). Check the release notes before upgrading.

## Run the Cloud application source

The browser dashboard, hosted REST API and remote MCP server are a separate application in [`apps/cloud`](../apps/cloud). Running it requires a Next.js runtime, Supabase Auth and Postgres, managed secrets and your own eligible provider applications or credentials.

Start with [local Cloud development](cloud/local-development.md) for the development environment. See the [deployment model and production checklist](cloud/deployment-model.md) and [hosted provider onboarding](providers/cloud-onboarding.md) before operating it publicly.

The managed service uses its configured provider applications and commercial infrastructure; those credentials, provider approvals, operational support and service entitlements do not transfer with the source code. The repository does not currently provide a turnkey production Cloud distribution.

For an operated service instead of your own infrastructure, see [Adport Cloud](https://app.adport.dev/login?mode=signup).
