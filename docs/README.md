# Adport documentation

Read these guides with search at [docs.adport.dev](https://docs.adport.dev/). The site is built from the Markdown files in this repository. [`apps/docs/navigation.mjs`](../apps/docs/navigation.mjs) lists the published pages.

## Get started

- [Quick start](quick-start.md): connect an account and run a first report with Adport Cloud or the CLI
- [Connect an AI assistant](connect-an-assistant.md): ChatGPT, Claude, Codex, Cursor and other clients
- [Preview and approve changes](approving-changes.md): what is checked, and the limits that apply by default
- [Projects and roles](projects-and-roles.md): separate clients and limit who can change ads
- [Performance comparison and change impact](cloud/weekly-review.md): compare results, review findings and approve a pause
- [CLI reference](cli.md): commands and options
- [Self-host Adport](self-hosting.md): local CLI and MCP, credentials and data ownership
- [Connect an ad platform](providers.md): required application credentials and permissions
- [Hosted provider onboarding](providers/cloud-onboarding.md): managed authorization and availability
- [Support](../SUPPORT.md) and [private security reports](../SECURITY.md)

## Work with advertising and analytics

- [Reporting semantics](reporting-semantics.md): currencies, date ranges, attribution and comparison limits
- [Project brief and monthly budgets](cloud/project-brief.md): client goals, budget pacing, and rules for ad changes
- [Alerts and scheduled reports](cloud/alerts-and-reports.md): email alerts for spend, CPA and ROAS, and daily, weekly or monthly reports
- [Send conversions](send-conversions.md): tell your ad platforms about store sales, phone orders and leads from one CSV
- [Copy campaigns](duplicate-campaigns.md): copy campaigns, ad groups and ads on every ad platform
- [Customer lists](customer-lists.md): upload one CSV to Google, Meta, Microsoft, TikTok, Snapchat, Pinterest, Reddit, X or LinkedIn
- [Write safety and audit](write-safety.md): previews, approval binding, policy and audit records
- [Creative editing and private media](creative-media.md): visual tools, project uploads and provider workflows
- [Google Tag Manager](../packages/gtm/README.md): tracking configuration and guarded publishing
- [Website analytics adapters](providers/website-analytics.md) and [Google Analytics / Search Console](providers/google-analytics.md), [Matomo](providers/matomo.md), [PostHog](providers/posthog.md)

| Platform | Guides |
| --- | --- |
| Google Ads | [Connection](providers/google-ads.md), [Targeting](providers/google-targeting.md), [Audiences](providers/google-audiences.md), [Conversions](providers/google-conversions.md), [Conversion goals](providers/google-conversion-goals.md), [Experiments](providers/google-experiments.md), [Performance Max](providers/google-performance-max.md), [Change history](providers/google-change-history.md) |
| Meta Ads | [Connection](providers/meta-ads.md), [Campaigns and ad sets](providers/meta-campaigns.md), [Ads and previews](providers/meta-ad-creation.md), [Audiences](providers/meta-audiences.md), [Custom conversions](providers/meta-conversions.md), [Conversions from your server](providers/meta-server-events.md), [A/B tests](providers/meta-ab-tests.md), [Change history](providers/meta-change-history.md), [App campaigns](providers/meta-app-campaigns.md) |
| TikTok Ads | [Connection](providers/tiktok-ads.md), [Campaigns and creative](providers/tiktok-campaign-setup.md), [Automated rules](providers/tiktok.md), [Conversions from your server](providers/tiktok-events.md), [Custom audiences](providers/tiktok-custom-audiences.md), [Audience authoring](providers/tiktok-audience-authoring.md), [Audience sharing](providers/tiktok-audience-sharing.md), [Catalog lifecycle](providers/tiktok-catalog-lifecycle.md), [Catalog events](providers/tiktok-catalog-event-sources.md), [Catalog videos](providers/tiktok-catalog-videos.md), [JSON products](providers/tiktok-json-products.md), [Change history](providers/tiktok-change-history.md) |
| Apple Ads | [Connection](providers/apple-ads.md), [Campaign setup](providers/apple-campaign-setup.md) |
| Microsoft Advertising | [Connection and tools](providers/microsoft.md), [Targeting](providers/microsoft-general-targeting.md), [Audiences](providers/microsoft-audiences.md), [Conversion goals](providers/microsoft-conversions.md), [Offline conversions](providers/microsoft-offline-conversions.md), [Change history](providers/microsoft-change-history.md) |
| Reddit Ads | [Campaigns](providers/reddit-campaign-setup.md), [Catalogs](providers/reddit-catalogs.md), [Products and sets](providers/reddit-catalog-content.md), [Feeds](providers/reddit-catalog-feeds.md), [Change history](providers/reddit-change-history.md) |
| Snapchat Ads | [Connection](providers/snapchat.md), [Campaigns](providers/snapchat-campaign-setup.md), [Change history](providers/snapchat-change-history.md) |
| Spotify Ads | [Connection](providers/spotify.md), [Campaign drafts and media](providers/spotify-campaign-setup.md) |
| Pinterest Ads | [Connection](providers/pinterest.md), [Campaigns](providers/pinterest-campaign-setup.md), [Budgets](providers/pinterest-budgets.md), [Catalog items](providers/pinterest-catalog-items.md), [Product groups](providers/pinterest-product-groups.md), [Local inventory](providers/pinterest-local-inventory.md) |
| LinkedIn Ads | [Connection and tools](providers/linkedin.md), [Audiences](providers/linkedin-audiences.md), [Conversions](providers/linkedin-conversions.md) |
| X Ads | [Connection](providers/x.md), [Account media](providers/x-account-media.md), [Direct media](providers/x-direct-media.md), [Posts](providers/x-posts.md), [Scheduled posts](providers/x-scheduled-posts.md), [Reposts](providers/x-reposts.md), [Promoted accounts](providers/x-promoted-accounts.md), [Preroll CTAs](providers/x-preroll-ctas.md) |
| OpenAI Ads | [Connection and tools](providers/openai.md), [Change history](providers/openai-change-history.md) |
| Gravity | [Connection and tools](providers/gravity.md) |
| eBay Ads | [Promoted Listings connection, eligibility and tools](providers/ebay.md) |

Platform offerings and authorization requirements vary. See the [provider guide](providers.md) for coverage and verification limits.

## Run or develop Cloud

[Create a free account](https://app.adport.dev/login?mode=signup) to try the managed service. See the [self-hosting guide](self-hosting.md) for the distinction between local installations and Cloud source.

- [Self-managed Cloud deployment](cloud/self-managed.md), [local Cloud development](cloud/local-development.md) and [deployment model](cloud/deployment-model.md)
- [Hosted provider onboarding](providers/cloud-onboarding.md) and [remote MCP lifecycle](providers/mcp-http.md)
- [Account selection](cloud/account-selection.md) and [Meta Page selection](cloud/meta-page-selection.md)
- [Organizations and projects](cloud/organizations-and-projects.md)
- [Cloud pricing](https://adport.dev/pricing)
- [Assistant plugins](../integrations/assistants/README.md) and [reporting integrations](https://github.com/ynnickw/adport-integrations)

## Contribute and maintain

- [Add an advertising provider](adding-a-provider.md)
- [Contributing](../CONTRIBUTING.md), [roadmap](../ROADMAP.md), [governance](../GOVERNANCE.md), [license and attribution](licensing.md), and [repository structure](maintainers/repository-structure.md)
- [Release process](maintainers/releasing.md) and [GitHub releases](https://github.com/ynnickw/adport/releases)
- [Provider brand assets](maintainers/provider-brand-assets.md) and [dashboard design and interaction guidelines](maintainers/dashboard-design.md)
- [Cloud pricing catalog](cloud/pricing.md), [legacy waitlist](cloud/waitlist.md), and [product analytics](cloud/product-analytics.md)
- [Email templates](maintainers/email-templates.md)

Connector review guides live under [maintainers/connectors](maintainers/connectors/README.md). Dated test logs and original host captures are kept in its [archive](maintainers/connectors/archive/README.md), separately from current setup instructions. Generated screenshots and icon exports belong in ignored `artifacts/`.
