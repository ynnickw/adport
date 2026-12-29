# Adport integrations

| Where you work | What you can do |
| --- | --- |
| [Chrome, Edge and Firefox](browser/) | Check today's spend and ROAS in the Campaign Guard popup. |
| [Raycast](raycast/) | Run **Check Ad Spend** from the launcher. |
| [Discord](discord/) | Post yesterday's results to a private channel. |
| [Supabase](supabase/) | Sync daily account reports with an Edge Function or Node scheduler. |
| [Zapier](zapier/) | Test the native report action privately or connect through MCP. |
| [n8n and Activepieces](#n8n-and-activepieces) | Schedule reports in a workflow. |
| [Kiro](kiro/POWER.md) | Import the `kiro` folder as a custom Power and complete OAuth. |

For other assistants, see the [plugin directory](../plugins/).

These adapters read advertising data through [Adport](https://adport.dev).
For key-based connections, use a separate project key with only `tools:read` for each installation.
Keys inherit the project's account selection. Check that selection before
sharing data with a channel or external service. Never paste keys into chat.
Report summaries keep currencies separate. N/A means unavailable.
Review links open the signed-in [approvals page](https://app.adport.dev/dashboard/approvals).
Verify the project and preview before approving or declining there.

## n8n and Activepieces

### n8n

Install [n8n-nodes-adport](https://www.npmjs.com/package/n8n-nodes-adport)
from **Settings → Community Nodes** on self-hosted n8n. Select **Adport →
Get Report** and choose Today, Yesterday or Last 7 Days. Each input produces
one account report including totals by currency, warnings and truncation status.

Adport maintains the [node source, credentials guide and example workflow](https://github.com/ynnickw/n8n-nodes-adport)
in a dedicated repository. Use that repository for changes and releases.

### Activepieces

See the [piece source](activepieces/). Install [@adport/piece-adport](https://www.npmjs.com/package/@adport/piece-adport)
from **Settings → My Pieces → Install Piece** on an instance supporting
custom pieces. Choose **Get ad performance**, connect a read-only key and
select a reporting period. Check that `summary.complete` is true before you
use the totals. `errors` names platforms that could not be read.

## Daily Discord digest

Follow the [bot and container setup](discord/). Each scheduled run posts once, including retries.

## Sync daily account metrics to Supabase

Choose the [Edge Function](supabase/) or the [Node scheduler](supabase/README.md#node-scheduler). Run only one per source.

## Development

Run `pnpm check:integrations` from the repository root with Node.js 24, npm, `zip` and `unzip`. It reinstalls locked dependencies in Activepieces, Raycast and Zapier, builds the piece and extension, validates Zapier, packages both browser archives and runs tests with synthetic data. No account credentials are needed.

Keep independently distributed packages self-contained. The browser, Discord and Supabase share [the report client](shared/report.mjs). Run the [Discord container smoke test](discord/) when its build context changes.
