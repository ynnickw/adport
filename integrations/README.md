# Adport integrations

These adapters read advertising data through [Adport](https://adport.dev).
Use a separate project key with only `tools:read` for each installation.
Keys inherit the project's account selection. Check that selection before
sharing data with a channel or external service. Never paste keys into chat.
Report summaries keep currencies separate. A dash means unavailable.
Review links open the signed-in [approvals page](https://app.adport.dev/dashboard/approvals).
Verify the project and preview before approving or declining there.

## Browser and Raycast

Run `cd browser && node package.mjs` with Node 22+ and zip. Extract chromium.zip
and select Load unpacked in Chrome or Edge developer mode. For a temporary
Firefox installation select firefox.zip in about:debugging. Open Campaign Guard
and enter the project key. The popup uses local extension storage, which is
not an encrypted vault. Remove clears the key. No tabs or page contents are read.
Only the key and report parameters go to app.adport.dev. No analytics.
[Privacy](https://adport.dev/privacy) · [Support](https://adport.dev/support)

In raycast, install dependencies with npm install and run npm run dev.
Set the password preference and use Check Ad Spend. For store submission,
use the authenticated publisher's Raycast handle in package.json and run
npx ray lint. The current GitHub handle is a placeholder.

## Zapier and Kiro

In Zapier, add a Schedule trigger and an [MCP Client](https://help.zapier.com/hc/en-us/articles/38777069364109-Connect-remote-MCP-servers-to-Zapier-using-MCP-Client)
action. Connect https://app.adport.dev/mcp over Streamable HTTP with OAuth.
Grant read access for one project. Choose report and supply the arguments in
[zapier/report.json](zapier/report.json). Test the action. Enable Parse Content
if needed. Stop the Zap if summary.complete is false or warnings is nonempty.
Loop over structuredContent.summary.groups and map currency, metrics.spend
and metrics.roas to your private destination. Review its audience before enabling.

In Kiro, import the kiro directory as a custom Power and complete OAuth.
For Hermes see [the plugin guide](../plugins/hermes/README.md).

## n8n and Activepieces

In n8n run npm pack in this repository's n8n adapter directory and install the
tarball into your self-hosted instance's custom nodes directory. Restart n8n.
Add an Adport project credential and select the reporting period. Each input
produces one complete report object including warnings and truncation status.

In activepieces run npm install, npm run build and npm pack. Upload the
tarball as a private piece to an instance that supports custom pieces. Add
Get ad performance, connect a read-only key and choose a period.
Run node --test test.mjs from integrations after building the piece.

## Daily Discord digest

Install your bot in a private server with View Channel and Send Messages in
one authorized channel. Set DISCORD_CHANNEL_ID, DISCORD_BOT_TOKEN and
ADPORT_API_KEY in a scheduler secret store. Schedule node integrations/discord/daily.mjs
once per day after provider reporting settles. Each invocation posts once,
including on reruns. The digest contains yesterday's currency totals and a
link to review changes. No message content intent or incoming commands needed.

## Sync daily account metrics to Supabase

Use a dedicated hosted Supabase project. Run [setup.sql](supabase/setup.sql)
once in its SQL editor. The table has row-level security and no client policies.
Keep SUPABASE_SERVICE_ROLE_KEY (legacy service role JWT with broad project
access) on the server. Set SUPABASE_URL, ADPORT_API_KEY and ADPORT_SOURCE
(a unique stable label per Adport project). Schedule
`node integrations/supabase/sync.mjs` daily. The script replaces the same
source and date on retries. Warnings or partial results abort the sync.
The stored account report includes identifiers and names. Restrict access
and set retention to fit your data policy.

Inspect recent totals in the SQL editor.

```sql
select source, day, g->>'currency' as currency,
       g->'metrics'->>'spend' as spend, g->'metrics'->>'roas' as roas
from public.adport_daily
cross join lateral jsonb_array_elements(report->'summary'->'groups') g
order by day desc limit 30;
```
