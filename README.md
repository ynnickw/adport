<div align="center">
  <a href="https://adport.dev"><img src=".github/assets/adport-logo.svg" width="56" height="56" alt="Adport website" /></a>
  <h1>Adport</h1>
  <p><strong>Find wasted ad spend and control what changes.</strong><br />Compare campaigns across platforms, inspect the evidence, and preview budget changes against your limits. Adport is open source and works with AI assistants through MCP or directly in your terminal.</p>
  <p>
    <a href="https://github.com/ynnickw/adport/actions/workflows/ci.yml"><img src="https://github.com/ynnickw/adport/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://www.npmjs.com/package/adport"><img src="https://img.shields.io/npm/v/adport" alt="npm version" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/packages-Apache--2.0-blue" alt="Packages: Apache 2.0" /></a>
    <a href="apps/cloud/LICENSE"><img src="https://img.shields.io/badge/cloud-AGPL--3.0-blue" alt="Cloud: AGPL 3.0" /></a>
    <a href="https://glama.ai/mcp/servers/ynnickw/adport"><img src="https://glama.ai/mcp/servers/ynnickw/adport/badges/score.svg" alt="Glama MCP server score" /></a>
  </p>
  <p><strong><a href="#quick-start">Run locally</a> · <a href="docs/cloud/self-managed.md">Self-host the dashboard</a> · <a href="https://app.adport.dev/login?mode=signup">Try Adport Cloud</a></strong></p>
  <p><a href="https://docs.adport.dev/">Documentation</a> · <a href="#connect-an-ai-agent">Connect an assistant</a> · <a href="#providers">Providers</a> · <a href="#how-write-approval-works">Write safety</a> · <a href="https://github.com/ynnickw/adport/releases">Releases</a> · <a href="#contributing-and-support">Contribute</a></p>
</div>

| I want to… | Start here |
| --- | --- |
| Compare my campaigns | [Performance comparison](docs/cloud/weekly-review.md) · [Reporting guide](docs/reporting-semantics.md) |
| Give an assistant read-only access | [Connect an AI agent](#connect-an-ai-agent) |
| Review an ad change safely | [Preview and approval](#how-write-approval-works) |
| Add support for a platform | [Provider development](docs/adding-a-provider.md) |

## See Adport in action

[![Watch the Adport demo on YouTube](.github/assets/adport-demo-poster.jpg)](https://www.youtube.com/watch?v=o7HQEG8k_NY)

[Watch on YouTube](https://www.youtube.com/watch?v=o7HQEG8k_NY) · [Watch on adport.dev](https://adport.dev/#video)

## What you can do

> Which campaigns spent more this week but converted less? Show the evidence by account and currency. Preview a 10% budget cut for the worst performer and wait for my approval.

Use this request with an assistant connected to Adport. [Check platform support](#providers) for budget changes and [how approvals work](#how-write-approval-works) before enabling writes.

- **Report across ad accounts.** Use provider-native queries or normalized reports with explicit currencies and attribution limits.
- **Review campaign changes before applying them.** Inspect supported updates to campaigns, budgets, and status, then approve the exact operation.
- **Audit campaign performance.** Find wasted spend, low CTR, CPA outliers, and below-break-even ROAS. Review the evidence and track findings as open, dismissed, or applied.
- **Work in your terminal or AI agent.** The CLI, Model Context Protocol (MCP) server, and Cloud use the same provider modules, tool schemas, and policy checks.

## Quick start

### Explore without credentials

Install with **Node.js 22.13 or newer**. Inspect the available tools and your local safety policy before connecting an account.

```sh
npm install -g adport
adport --version
adport tools list
adport policy
```

On a fresh install, the default policy starts new campaigns paused, caps changes to existing positive budgets at 25% and expires approvals after 15 minutes. [Review the policy settings](docs/write-safety.md) before using a real account.

### Run your first report

To use a real account, follow the [provider connection guide](docs/providers.md) to create your own provider application or obtain its required credentials, then connect:

```sh
adport connect google
adport doctor
adport accounts --provider google
adport report --provider google --metrics spend,clicks,conversions,roas --range last_7_days
```

Use the appropriate connection ID from [supported providers](#providers). With no credentials, account and report calls return `NOT_CONNECTED`. See [self-hosting](docs/self-hosting.md) for installation, configuration and data ownership.

## Connect an AI agent

For managed connections, use the [ChatGPT app](https://chatgpt.com/plugins/plugin_asdk_app_6ac8e34c80f88191ab5020c82b00e652), [Claude plugin](https://claude.ai/plugins/id/99f7efba-b360-4b90-828f-f66eea23771b%40anthropic-plugin-directory), [Antigravity plugin](integrations/assistants/antigravity/README.md), [Cursor configuration](mcp.json), or [hosted MCP setup](plugins/adport/README.md) for compatible clients. Hosted MCP uses Cloud OAuth; its availability and permissions are separate from local stdio.

For guided audits and recurring reviews, try [Ads Autopilot](https://github.com/ynnickw/ads-autopilot). This optional skill works with Adport or CSV exports. You approve each proposed change by default.

### Local MCP

For a read-only first session, connect the local server to Claude Code with the reporting profile.

```sh
claude mcp add adport -- adport mcp --profile reporting
```

Ask “Which campaigns drove the biggest increase in spend over the last seven days? Show each currency separately.”

For the standard tool set, including guarded writes, use this command instead:

```sh
claude mcp add adport -- adport mcp
```

For other clients that support stdio MCP, use:

```json
{
  "mcpServers": {
    "adport": {
      "command": "adport",
      "args": ["mcp"]
    }
  }
}
```

The standard profile lets you request a preview. Try “Preview pausing this campaign and show the before and after.”

## Providers

The advertising providers below have local connection commands, normalized reports, and guarded write tools. Check the capability and setup guides for each provider's supported operations and live verification status.

| Provider | Connection ID | Capabilities and setup |
| --- | --- | --- |
| Google Ads | `google` | [GAQL, campaigns, ad groups, keywords, RSA copy/status, budgets, bidding](docs/providers/google-ads.md) |
| Meta Ads | `meta` | [Insights, ads, creatives/media, targeting, audiences, budgets, status](docs/providers/meta-ads.md) |
| TikTok Ads | `tiktok` | [Reports, campaigns, budgets, status, sandbox support](docs/providers/tiktok-ads.md) |
| Apple Ads | `apple` | [Campaigns, ad groups, keywords, creatives, reports](docs/providers/apple-ads.md) |
| Microsoft Advertising | `microsoft` | [Detailed reports, campaigns, ad groups, keywords/exclusions, RSAs, images/extensions, targeting, budgets, status](docs/providers/microsoft-ads.md) |
| Reddit Ads | `reddit` | [Campaign children, creative/media, structured posts, targeting, reports](docs/providers/reddit-ads.md) |
| Snapchat Ads | `snapchat` | [Campaign hierarchy, creative/media, targeting, audiences, measurement](docs/providers/snapchat.md) |
| Spotify Ads | `spotify` | [Reports, unpublished drafts, campaign status, ad-set delivery](docs/providers/spotify.md) |
| Pinterest Ads | `pinterest` | [Discovery, reports, campaigns, budgets, status](docs/providers/pinterest.md) |
| LinkedIn Ads | `linkedin` | [Campaigns/groups, targeting, bids, text creatives and image library](docs/providers/linkedin.md) |
| X Ads | `x` | [Campaigns, line items, targeting, draft creatives, cards/media and analytics](docs/providers/x.md) |
| OpenAI Ads | `openai` | [Ads in ChatGPT: reports, campaigns, ad groups, ads, status, spend limits](docs/providers/openai.md) |
| Gravity | `gravity` | [Ads in AI assistants, campaigns, ads, budgets, conversion tracking and reporting](docs/providers/gravity.md) |
| eBay Ads | `ebay` | [Promoted Listings General and Priority: eligibility, campaigns, promoted listings, reports, status, daily budget, ad rate](docs/providers/ebay.md) |

Read-only analytics sources:

| Source | Connection ID | Capabilities and setup |
| --- | --- | --- |
| Google Analytics 4 | `ga4` | [Acquisition outcomes and conversion goals](docs/providers/google-analytics.md) |
| Google Search Console | `gsc` | [Search analytics, sitemaps, URL inspection](docs/providers/google-analytics.md) |
| Matomo | `matomo` | [Acquisition outcomes and conversion goals](docs/providers/matomo.md) |
| PostHog | `posthog` | [Acquisition outcomes, Actions and custom-event goals](docs/providers/posthog.md) |

For tracking configuration, [Google Tag Manager](docs/providers/google-tag-manager.md) (`gtm`) supports guarded configuration and publishing tools; it does not provide performance reports.

Provider application approval, account access, and available metrics depend on the platform. The [connection guides](docs/providers.md) record prerequisites and testing limits. Reports preserve currency and attribution differences; see [reporting semantics](docs/reporting-semantics.md) before comparing providers.

## How write approval works

```mermaid
flowchart LR
    A[Propose change] --> B[Preview and policy checks]
    B --> C{Approve exact operation?}
    C -->|Yes| D[Apply with pending ID]
    C -->|No| E[No change]
    D --> F[Audit record]
```

1. Call a write tool with the proposed arguments. The first call returns a preview, budget deltas, policy coercions, and a short-lived `pending_operation_id`.
2. Review the preview. Policy forces new campaigns to start paused and reports that adjustment in the preview.
3. Repeat the call with identical arguments and the pending ID to apply it.

The policy engine rejects changed arguments, expired approvals, protected accounts, and budget-cap violations. Applied provider changes go in an append-only audit trail. Recommendations use the same approval flow.

```sh
adport tools list
adport audit run
adport recommendations list
adport policy
adport audit show --limit 50
```

Local state lives under `${ADPORT_HOME:-~/.config/adport}`. The local tools store credentials in `credentials.json` with mode `0600` and read policy from `policy.yaml`. See the [write-safety contract](docs/write-safety.md) for the full behavior, including provider-side validation limits, and the [privacy policy](https://adport.dev/privacy) for Cloud data handling.

## Local or Cloud

All three deployment choices use the shared provider tools and write-safety engine.

| | Local CLI and MCP | Self-managed dashboard | Managed Adport Cloud |
| --- | --- | --- | --- |
| Setup | [Install from npm](docs/self-hosting.md) | [Deploy the Cloud container](docs/cloud/self-managed.md) with your own Supabase | [Connect accounts](docs/providers/cloud-onboarding.md) through managed authorization where available |
| Interfaces | Terminal, stdio MCP | Dashboard, REST, remote MCP | Dashboard, hosted REST, CLI via Cloud API, remote MCP |
| Credentials and approvals | Own provider applications | Own provider applications | Managed where available |
| Writes | Local policy and provider permissions | Project roles, operator capacity, provider permissions and policy | Project roles, plan, provider permissions and policy |
| Data and operations | Local data; no telemetry | Your infrastructure, storage, backups and updates | Managed encrypted credentials, approvals and audit records |
| Cost and source | [Apache-2.0](LICENSE), free | [AGPL-3.0](apps/cloud/LICENSE), your infrastructure and provider costs | Manage 2 ad accounts free with 1 editor. Paid plans add accounts, editors and audit history. |

Business and Enterprise include [SAML single sign-on](docs/cloud/saml.md) with assisted setup.

See [Cloud pricing](https://adport.dev/pricing), [team access](docs/cloud/organizations-and-projects.md), [licensing](docs/licensing.md), and the [deployment model](docs/cloud/deployment-model.md).

## Development

```sh
git clone https://github.com/ynnickw/adport.git
cd adport
corepack enable
pnpm install --frozen-lockfile
pnpm check
pnpm build
pnpm test
pnpm typecheck
```

The [documentation website](https://docs.adport.dev/) is built from the Markdown files in this repository with `pnpm --filter @adport/docs build`. To publish a new guide, add it to `apps/docs/navigation.mjs`.

For a [first contribution](CONTRIBUTING.md#get-started), use `pnpm setup:oss` to build the CLI, MCP server and providers without the Cloud application. Then try `pnpm demo` to explore synthetic campaign reports offline.

The repository pins pnpm in `package.json`. Advertising credentials are unnecessary for the default build and tests. Optional database and HTTP integration checks are documented in the [Cloud development guide](docs/cloud/local-development.md).

| Path | Purpose |
| --- | --- |
| [`packages/core`](packages/core/) | Tool registry, policy engine, credentials and audit rules |
| [`packages/{provider}`](packages/) | Platform adapters and wire-contract tests |
| [`packages/cli`](packages/cli/), [`packages/mcp`](packages/mcp/) | CLI and stdio MCP adapters |
| [`apps/cloud`](apps/cloud/) | Dashboard, authorization, REST and remote MCP |
| [`supabase`](supabase/) | Cloud database migrations and tenant-isolation checks |
| [`integrations/assistants`](integrations/assistants/) | MCP assistant configurations |
| [`docs`](docs/), [`apps/docs`](apps/docs/) | Guides, release notes and documentation site generator |
| [`scripts`](scripts/) | Repository checks, release and operations tooling |

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full workflow and the [repository structure guide](docs/maintainers/repository-structure.md) for file ownership, generated assets, and directory conventions.

## Workflow automation

Browse [all integrations](https://github.com/ynnickw/adport-integrations) to check spend in your browser or Raycast, send a daily Discord digest, sync reports to Supabase or build a Zapier workflow.

Use the [Adport node for n8n](https://www.npmjs.com/package/n8n-nodes-adport) or the [Adport piece for Activepieces](https://www.npmjs.com/package/@adport/piece-adport) to schedule read-only account reports. See the [installation guide](https://github.com/ynnickw/adport-integrations/blob/main/integrations/README.md#n8n-and-activepieces) for credentials and examples.

## Contributing and support

New here? Browse [good first issues](https://github.com/ynnickw/adport/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or [learn how to add a provider](docs/adding-a-provider.md). You can run the default tests without an ad account.

Bug fixes, documentation, provider tests, and practical feedback from advertisers are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), the [roadmap](ROADMAP.md) and [governance](GOVERNANCE.md); commits require a DCO sign-off (`git commit -s`), and first-time contributors sign the [contributor agreement](CLA.md). The [release guide](docs/maintainers/releasing.md) explains versioning, verification, and publishing.

Use [GitHub Discussions](https://github.com/ynnickw/adport/discussions) for questions and ideas, and [GitHub issues](https://github.com/ynnickw/adport/issues/new/choose) for reproducible bugs and feature proposals. See [SUPPORT.md](SUPPORT.md) for help, [SECURITY.md](SECURITY.md) for private vulnerability reports, and the [Code of Conduct](CODE_OF_CONDUCT.md) for community expectations.

## License

The CLI, MCP server, provider packages and shared core are licensed under [Apache 2.0](LICENSE). The [Cloud application](apps/cloud/LICENSE) and its [database schema](supabase/LICENSE) are licensed under AGPL-3.0-only. Previously granted licenses and third-party notices remain intact. See the [licensing guide](docs/licensing.md).
