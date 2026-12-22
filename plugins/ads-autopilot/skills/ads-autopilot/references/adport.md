# Adport tools

[Adport](https://adport.dev) connects ad accounts to an assistant over MCP or the command line. This skill does not need it, but the tool names in the other files come from it.

Connect it: `claude mcp add --transport http --scope user adport https://app.adport.dev/mcp`. Other assistants are in the [connection guide](https://docs.adport.dev/connect-an-assistant). It also [runs locally](https://github.com/ynnickw/adport#quick-start) without an account.

## Read

| Need | Tool |
| --- | --- |
| Accounts and currencies | `accounts_list` |
| The same metrics from every platform | `report` with `level`, `metrics`, `date_range`. `granularity: "day"` for up to 31 days |
| Quick check for waste and outliers | `audit_preview` (saves nothing) |
| What this connection can do | `capabilities_list` |
| Anything in Google Ads | `google_gaql` |
| Anything in Meta Insights | `meta_insights` |
| Existing alerts and reports | `alerts_list`, `scheduled_reports_list` (Adport Cloud) |

Set `continue_on_error: true` when you read several platforms, and name the ones that failed. A missing metric is missing, not zero.

## Change

Every write takes two calls:

1. Call without `pending_operation_id`. You get a preview, the budget difference and an ID. Nothing has changed.
2. Call again with exactly the same input plus `pending_operation_id`. It is applied once.

In `propose` mode, wait for the user to approve that preview between the two calls. In `bounded` mode, `ALLOW` from the guard stands for the owner's written approval, and only for that change. If the user has other instructions that require approval of each preview, those win.

A rejected preview means that something differs from what was approved, or a limit was hit. Report it. Do not look for a way around it.

## Money units

Reports use whole currency units. Budget tools do not all do that:

| Tool | Unit | €25 a day |
| --- | --- | --- |
| `google_set_budget` | micros | `daily_budget_micros: 25000000` |
| `meta_set_budget` | cents | `daily_budget_cents: 2500` |
| `microsoft_set_budget` | whole units | `daily_budget: 25` |

For other platforms, read the tool's description first. Always check the amount in the preview before you apply it.

## Alerts and email reports

`alert_save` and `scheduled_report_save` watch accounts between runs. They need Adport Cloud and write access. They send emails and never change a campaign. Use them for limits that cannot wait for the next run.
