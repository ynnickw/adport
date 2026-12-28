# Connector maintenance

These are maintainer review guides, separate from the [local CLI and MCP setup](../../../README.md#connect-an-ai-agent) and the [distributable agent plugin](../../../plugins/adport/README.md).

- [OpenAI connector review guide](openai-plugin.md)
- [Anthropic connector review guide](anthropic-connector.md)
- [API tool search and benchmark](tool-search.md)
- [Generate portal icons](icons.md)
- [Historical verification records](archive/README.md)

Review guides contain dated observations. Recheck provider permissions, host behavior, and portal requirements before a new submission; source availability is not evidence of approval.

Render fixture previews with `pnpm --filter @adport/mcp render:submission-previews`. Outputs go to ignored `artifacts/connectors/previews/`; portal icon exports go to `artifacts/connectors/icons/`. Generate fresh files for inspection and upload instead of committing reproducible exports. In-host captures and their historical evidence boundaries remain in the archive.

## Check hosted MCP independently

Run `node scripts/cloud/check-hosted-mcp.mjs` from the repository root with a read-only project key supplied through `ADPORT_API_KEY`. For OAuth, supply only `ADPORT_MCP_ACCESS_TOKEN` from an authorized client and pass `--project <project-uuid>`. Keep credentials in the environment and out of command arguments, files and logs. The checker sends requests only to `https://app.adport.dev/mcp` and refuses redirects.

By default it checks discovery only. It compares every page with the read entries of the [hosted manifest](../../../apps/cloud/test/fixtures/hosted-tools.txt), including permission modes, OAuth project routing and top-level provider choices. Project keys omit `projects_list`. Use `--full` to compare an existing read/write grant with all entries. This changes the expected catalog only. A limited profile, platform selection or project rollout can legitimately produce differences. Check the grant before treating a difference as a server regression.

Add one `--provider` per platform to probe enabled accounts in the selected project. For example, with a project key already in the environment, run `node scripts/cloud/check-hosted-mcp.mjs --provider ga4 --provider gsc --provider google`. This reads goals for analytics, site metadata for Search Console, containers for Tag Manager and yesterday’s account report for ads. An empty report can succeed. Missing accounts and failed reads are flagged. No write tools or previews run.

Exit code 0 means the requested checks passed, 1 indicates catalog differences or failed probes, and 2 indicates setup, authorization or discovery failure. Output omits credentials, project and account IDs, report data and server error bodies. Compare the host's actual tool inventory separately. A passing direct check cannot establish that a published connector refreshed its tools.
