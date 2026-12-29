# Adport integrations

These adapters read advertising data through [Adport](https://adport.dev).
Use a separate project key with only `tools:read` for each installation.
Keys inherit the project's account selection. Check that selection before
sharing data with a channel or external service. Never paste keys into chat.
Report summaries keep currencies separate. N/A means unavailable.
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
verify that npx ray profile matches the author in package.json, then run
npx ray lint and npx ray publish.

## Zapier and Kiro

The [native Zapier integration](zapier/README.md) provides a read-only report
action for private testing before publication.

For MCP, add a Schedule trigger and an [MCP Client](https://help.zapier.com/hc/en-us/articles/38777069364109-Connect-remote-MCP-servers-to-Zapier-using-MCP-Client)
action. Connect https://app.adport.dev/mcp over Streamable HTTP with OAuth.
Grant read access for one project. Choose report and supply the arguments in
[zapier/report.json](zapier/report.json). Test the action. Enable Parse Content
if needed. Stop the Zap if summary.complete is false or warnings is nonempty.
Loop over structuredContent.summary.groups and map currency, metrics.spend
and metrics.roas to your private destination. Review its audience before enabling.

In Kiro, import the kiro directory as a custom Power and complete OAuth.
For Hermes see [the plugin guide](../plugins/hermes/README.md).

## n8n and Activepieces

### n8n

Install [n8n-nodes-adport](https://www.npmjs.com/package/n8n-nodes-adport)
from **Settings → Community Nodes** on self-hosted n8n. Select **Adport →
Get Report** and choose Today, Yesterday or Last 7 Days. Each input produces
one account report including totals by currency, warnings and truncation status.

Adport maintains the [node source, credentials guide and example workflow](https://github.com/ynnickw/n8n-nodes-adport)
in a dedicated repository. Use that repository for changes and releases.

### Activepieces

Install [@adport/piece-adport](https://www.npmjs.com/package/@adport/piece-adport)
from **Settings → My Pieces → Install Piece** on an instance supporting
custom pieces. Choose **Get ad performance**, connect a read-only key and
select a reporting period. Check that `summary.complete` is true before you
use the totals. `errors` names platforms that could not be read.

To test from source, run `npm install` and `npm run build` in activepieces,
then run `node --test test.mjs` from integrations with Node 22.18 or later.

## Daily Discord digest

The official Adport app's `/adport` command replies privately with setup help
and a link to the signed-in approvals dashboard. It never reads your reports.
Installing the public app does not schedule deliveries. For automated reports,
use a bot you control and configure your scheduler as follows.

Install your bot in a private server with View Channel, Send Messages and Embed Links in
one authorized channel. Set DISCORD_CHANNEL_ID, DISCORD_BOT_TOKEN and
ADPORT_API_KEY in a scheduler secret store. Schedule node integrations/discord/daily.mjs
once per day after provider reporting settles. Each invocation posts once,
including on reruns. The digest contains yesterday's spend, ROAS, conversions and conversion value by currency and a
link to review changes. It names platforms that could not be read. If no
platform returns data, the job fails without a post. No message content intent or incoming commands needed.

For a container scheduler, build from the integrations directory. The smoke
test uses synthetic inputs with networking disabled and sends no messages.

```sh
docker build -f discord/Dockerfile -t adport-discord:local .
docker run --rm --network none --read-only \
  -v "$PWD/discord/smoke.mjs:/app/discord/smoke.mjs:ro" \
  adport-discord:local node discord/smoke.mjs
```

Schedule the image's default command only for an authorized destination.
Inject the three variables at runtime. The image runs as an unprivileged
user and exits after one digest. Disable automatic retries if duplicate
messages are unacceptable.

## Sync daily account metrics to Supabase

Run the [native Supabase Edge Function](supabase/README.md) or use the Node scheduler below. Choose one scheduler per source.

Use a dedicated hosted Supabase project. Run [setup.sql](supabase/setup.sql)
once in its SQL editor. The table has row-level security and no client policies.
Keep SUPABASE_SERVICE_ROLE_KEY (legacy service role JWT with broad project
access) on the server. Set SUPABASE_URL, ADPORT_API_KEY and ADPORT_SOURCE
(a unique stable label per Adport project). Schedule
`node integrations/supabase/sync.mjs` daily. Each run writes the last three
dates that have ended in every time zone and replaces rows that already exist.
Late conversions and a missed run are therefore corrected. Warnings or partial
results abort the sync.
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
