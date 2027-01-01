# Connector maintenance

See the [plugin README](../../../plugins/adport/README.md) for usage and the [local setup guide](../../../README.md#connect-an-ai-agent) for CLI and MCP setup.

## Validate the plugin

Run `claude --plugin-dir ./plugins/adport` for local development and `claude plugin validate ./plugins/adport --profile directory --strict` before distribution. See [API tool search](tool-search.md) and [widget coverage](widget-coverage.md) for runtime checks.

Keep marketplace applications, recordings and reviewer correspondence outside the source tree. Generate previews with `pnpm --filter @adport/mcp render:submission-previews` and follow the [icon guide](icons.md). Local exports belong in ignored `artifacts/connectors/`.

Compare saved tool catalogs with `node --experimental-strip-types scripts/connectors/check-connector-catalog.mjs production.json review.json google,meta`. Replace the example IDs with the providers you verified.

## Check hosted MCP independently

Run `node scripts/cloud/check-hosted-mcp.mjs` from the repository root with a read-only project key supplied through `ADPORT_API_KEY`. For OAuth, supply only `ADPORT_MCP_ACCESS_TOKEN` from an authorized client and pass `--project <project-uuid>`. Keep credentials in the environment and out of command arguments, files and logs. The checker sends requests only to `https://app.adport.dev/mcp` and refuses redirects.

By default it checks discovery only. It compares every page with the read entries of the [hosted manifest](../../../apps/cloud/test/fixtures/hosted-tools.txt), including permission modes, OAuth project routing and top-level provider choices. Project keys omit `projects_list`. Use `--full` to compare an existing read/write grant with all entries. This changes the expected catalog only. A limited profile, platform selection or project rollout can legitimately produce differences. Check the grant before treating a difference as a server regression.

Add one `--provider` per platform to probe enabled accounts in the selected project. For example, with a project key already in the environment, run `node scripts/cloud/check-hosted-mcp.mjs --provider ga4 --provider gsc --provider google`. This reads goals for analytics, site metadata for Search Console, containers for Tag Manager and yesterday’s account report for ads. An empty report can succeed. Missing accounts and failed reads are flagged. No write tools or previews run.

Exit code 0 means the requested checks passed, 1 indicates catalog differences or failed probes, and 2 indicates setup, authorization or discovery failure. Output omits credentials, project and account IDs, report data and server error bodies. Compare the host's actual tool inventory separately. A passing direct check cannot establish that a published connector refreshed its tools.
