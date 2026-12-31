# Adport reporting integrations

Use a separate [Adport project key](https://app.adport.dev/dashboard/developer) with only `tools:read` for each installation. Check the project's connected accounts and the destination audience first. Never commit a key. Reports can include account IDs and names. Protect logs, execution histories, spreadsheets and datasets. Use a single currency per calculation. Missing ROAS means unavailable.

## Workflows and clients

- **n8n** · Import one file from [n8n](n8n/) on a self-hosted instance with [n8n-nodes-adport 0.1.2](https://github.com/ynnickw/n8n-nodes-adport). Start with [cost per conversion](n8n/cost-per-conversion.json) and its [editor screenshot](n8n/cost-per-conversion.png). Edit the example USD and EUR targets. The other seven files are starter workflows. Supply your own destination credentials, addresses, sheet and channel IDs. Test with a private destination first. A rerun appends or sends again. The Code nodes require JavaScript execution.
- **Postman** · Import the [collection](postman/Adport.postman_collection.json) in Postman. Store the API key in your local Vault as adport-key. Requests use the fixed Adport reporting endpoint. Avoid sharing live responses.
- **Apify** · Build from the [apify](apify/) directory. Use the secret input for the key. Restrict dataset access.
- **[VS Code](https://marketplace.visualstudio.com/items?itemName=adport.adport) and Open VSX** · Run `npx @vscode/vsce package --no-dependencies` in [vscode](vscode/). Install the VSIX from Extensions and open Explorer. The same package supports compatible editors. Both the Actor and the editor use the same reporting client. When updating it, copy apify/report.js to vscode/report.mjs and run the tests.
- **Make** · Draft custom app components in [make](make/). Use the connection parameters and communication JSON in the connection editor. Add a search module with the report parameters and communication JSON. Keep credentials masked, review execution logs and verify the complete-report filter before sharing.
- **Microsoft Teams** · In Teams Workflows, create an incoming webhook workflow for a private channel that accepts Adaptive Cards. Keep its signed URL in TEAMS_WORKFLOW_URL and the read-only key in ADPORT_API_KEY. Run `node teams/digest.mjs` once per day after reporting closes. Optionally set WARNING_CURRENCY and WARNING_AMOUNT. A rerun posts again. Treat the webhook as a secret. This adapter uses Teams Workflows and requires no bot installation.
- **WordPress** · Zip the [adport-reports](wordpress/adport-reports/) folder and install in a WooCommerce staging site. Follow readme.txt. The widget compares yesterday's paid order totals less refunds with advertising spend in the store currency.

## Google

Copy Code.gs and appsscript.json from each folder into a separate Apps Script project. Review permissions and test before deploying. No account keys belong in the source.

- [Sheets](google-sheets/) is an Editor add-on. Test with a private spreadsheet. Use the Extensions menu to connect, refresh and optionally schedule a daily run in the 09:00 UTC hour. The script must reopen the target spreadsheet from a time-based trigger. Use a dedicated Adport daily tab and one project per spreadsheet. Disconnect before granting access to another user. Disconnecting does not erase existing rows.
- [Data Studio](data-studio/) is a Community Connector. Connect with a read-only key. Select the date range and filter to one currency before charting. The output contains period totals by currency. Do not aggregate returns across currencies.

## Grafana

Use the [Supabase sync](../supabase/) to populate a dedicated reporting database. Run [daily.sql](grafana/daily.sql) as the table owner. This view intentionally exposes only aggregated metrics across all synced sources. Grant SELECT on the view to a dedicated read-only Grafana role, never grant access to the base table or the service role. Keep access limited to users authorized for all those sources. Import [dashboard.json](grafana/dashboard.json) and select the PostgreSQL data source.

## Compare sales to spend

Run with Node 22+ from this directory. Set ADPORT_API_KEY and the provider credentials through a secret manager. Both scripts print only yesterday's aggregate comparison for currencies with Adport report rows. The sales-to-spend ratio includes non-advertising sales. It is not attributed ROAS.

- `node compare.mjs shopify` uses SHOPIFY_SHOP (your store.myshopify.com hostname) and SHOPIFY_ADMIN_TOKEN with read_orders. It adds current shop-currency order totals for paid and partially refunded orders created yesterday UTC, excluding tests and cancellations. Review the shop's order access requirements first.
- `node compare.mjs hubspot` uses HUBSPOT_TOKEN with crm.objects.deals.read. It totals amounts on won deals closed yesterday UTC. Only for a single-currency portal, set HUBSPOT_SINGLE_CURRENCY if deal currency is absent.

These scripts use existing merchant or CRM credentials. They do not provide a multi-tenant OAuth installation or public marketplace listings. Test with a sandbox before using live figures.

## Checks

Run `node --test report.test.mjs` and `node generate.mjs` from this directory. Regeneration updates the n8n, Postman and Grafana JSON. External publication and live destination checks are separate.

## Cloud installation entry points

- Teams personal tab: https://app.adport.dev/teams (entity adport-spend, scope personal). Set the content and website URLs to this path. Use the PNGs under teams for the color and outline icons. The tab sends a read-only key directly to the Adport reporting endpoint and clears the input on submission. The separate webhook scheduler does not run inside this tab.
- Standalone Shopify app: https://app.adport.dev/compare/shopify with callback https://app.adport.dev/api/compare/shopify and read_products,read_discounts. The hosted app does not request customer orders. Set SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET on the server. Point all three mandatory privacy topics to https://app.adport.dev/api/compare/shopify/privacy before distribution.
- HubSpot app: https://app.adport.dev/compare/hubspot with callback https://app.adport.dev/api/compare/hubspot and oauth plus crm.objects.deals.read. Set HUBSPOT_CLIENT_ID and HUBSPOT_CLIENT_SECRET on the server. Deals without a currency stop the comparison.

Sign in to Adport as an owner or admin and select the intended project before starting a comparison. Each run requires a new authorization. OAuth state expires after ten minutes. Only encrypted aggregate results are retained in the browser for five minutes. No provider token is saved. Verify in a test store or developer portal before submitting a public app.
