# Self-host Adport

Run the open-source command line and MCP server on your own machine. You need no Adport account, no database and no hosted sign-in service.

> [!TIP]
> Looking for the browser dashboard? See [Deploy the dashboard](cloud/self-managed.md). [Compare the options](cloud/deployment-model.md) if you are not sure.

## Install

Use Node.js 22.13 or newer. Node.js 22 and 24 are tested.

1. **Install** the command line. It includes the MCP server.

   ```sh
   npm install -g adport
   adport --version
   ```

2. **Connect a platform** with your own credentials. The [platform guides](providers.md) list what each one needs.

   ```sh
   adport connect google
   adport doctor
   ```

3. **Run a report:**

   ```sh
   adport report --provider google --metrics spend,clicks,conversions --range last_7_days
   ```

4. **Connect your assistant** to the [local server](connect-an-assistant.md#use-the-local-server). Your assistant starts it for you.

The ad platform decides who may use its API. Some require an app review. A local installation cannot use the platform approvals of Adport Cloud.

> [!WARNING]
> The local server talks to your assistant over stdio. Do not run it as a public web service.

## Where your data is

Everything is in `~/.config/adport`. Set `ADPORT_HOME` to use another folder, with the same value for the command line and the MCP server.

| Data | Where |
| --- | --- |
| Credentials | `credentials.json`, readable only by your user, or environment variables |
| Limits | `policy.yaml`. Print them with `adport policy` |
| Pending approvals | `pending/` |
| History | `audit/`, one file for each month |

The local tools contain no telemetry. Keep the folder and its backups private, and plan your own backups.

## Update

```sh
npm install -g adport@latest
```

You can also install an exact version. Read the [release notes](https://github.com/ynnickw/adport/releases) first.

## Next steps

<!-- cards -->
- [CLI](cli.md): Every command and option.
- [Deploy the dashboard](cloud/self-managed.md): Run the open-source dashboard with Docker and your own Supabase.
- [Set up platform sign-in](providers/cloud-onboarding.md): Configure ad platform apps for a hosted installation.
- [Dashboard development](cloud/local-development.md): Run the dashboard on your machine and test it.
<!-- /cards -->
