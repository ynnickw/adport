# CLI reference

The `adport` command runs reports, manages connections and calls the same tools an assistant uses. It needs Node.js 22.13 or newer.

```sh
npm install -g adport
adport help <command>
```

Every command below accepts `--help`. This page covers the main options.

## Connections

| Command | What it does |
| --- | --- |
| `adport connect <provider>` | Connects a platform in a guided setup. `--no-browser` prints the sign-in link instead of opening it |
| `adport disconnect <provider>` | Removes the connection from this machine |
| `adport doctor` | Checks the credentials and connection of every platform |
| `adport accounts` | Lists ad accounts. Add `--provider <id>` or `--json` |

Some platforms need extra permissions for certain features, for example `--conversions` for Reddit or `--catalog-management` for Pinterest. Run `adport connect --help` for the list, and see the [provider guide](providers.md) for the connection IDs.

## Reports

```sh
adport report --provider meta --level campaign --metrics spend,clicks,conversions --range last_7_days
```

| Option | Values | Default |
| --- | --- | --- |
| `--provider <id>` | One connection ID | All connected |
| `--level <level>` | `account`, `campaign`, `ad_group`, `ad` | `campaign` |
| `--metrics <list>` | Comma-separated metrics | `spend,impressions,clicks,conversions` |
| `--range <range>` | A preset or `START..END` | `last_7_days` |
| `--limit <n>` | Largest number of rows | `100` |
| `--json` | Machine-readable output | Off |

Platforms count conversions differently. Read [reporting semantics](reporting-semantics.md) before you compare them.

## Audits and recommendations

| Command | What it does |
| --- | --- |
| `adport audit run` | Checks connected accounts and saves findings. Uses the last 30 days unless you set `--range` |
| `adport recommendations list` | Lists open findings, most severe first |
| `adport recommendations apply <findingId>` | Previews the proposed action. Repeat it with `--pending <id>` to apply |
| `adport recommendations dismiss <findingId>` | Dismisses a finding for good |

An audit does not change your ads.

## Limits and history

| Command | What it does |
| --- | --- |
| `adport policy` | Shows the active limits and where they were loaded from |
| `adport audit show` | Shows recent changes. The default is 20 entries |
| `adport audit export` | Prints the history as `jsonl` or `json` for archiving |
| `adport audit note <text>` | Records a change you made outside Adport |

## Tools

```sh
adport tools list
adport tools run <name> --input '{"account_id":"..."}'
```

`tools run` calls any tool from the shared registry. Write tools return a preview first. See [preview and approve changes](approving-changes.md).

Add `--cloud-url https://app.adport.dev` to run the tool in Adport Cloud. The project API key is read from `ADPORT_API_KEY`.

## MCP server

`adport mcp` starts the local server over stdio. Your assistant normally runs this command for you.

| Option | What it does |
| --- | --- |
| `--profile <profile>` | `reporting`, `standard` or `full`. The default is `standard` |
| `--providers <ids>` | Only offers these platforms, for example `google,meta` |
| `--categories <names>` | Filters or unlocks categories, for example `audiences,measurement` |
| `--dynamic-toolsets` | Starts with the core tools and loads others on demand |

## Files

Credentials, limits, pending approvals and history are stored in `~/.config/adport`. Set `ADPORT_HOME` to use another directory. See [self-hosting](self-hosting.md) for backups and updates.
