# Adport documentation

## Use Adport

- [Quick start](../README.md#quick-start) and [MCP setup](../README.md#connect-an-ai-agent)
- [Provider connections](providers.md) covers local applications, credentials, and platform setup guides
- [Gravity advertiser connection and tools](providers/gravity.md)
- [Amazon Ads Sponsored Products connection and tools](providers/amazon.md)
- [eBay Promoted Listings connection, eligibility and tools](providers/ebay.md)
- [Unity Ads connection, install reporting and tools](providers/unity.md)
- [Matomo analytics](providers/matomo.md): read-only Matomo Cloud and self-hosted reports
- [PostHog analytics](providers/posthog.md): read-only PostHog Cloud (US/EU) and self-hosted acquisition and goals
- [Plausible analytics](providers/plausible.md): read-only Plausible Cloud and self-hosted reports
- [Reporting semantics](reporting-semantics.md): currencies, date ranges, attribution, and comparison limits
- [Write safety and audit](write-safety.md): previews, approval binding, policy, and audit records
- [Creative editing and private media](creative-media.md): visual tools, project uploads, immutable assets, and provider workflows
- [Google campaign targeting](providers/google-targeting.md): locations, exclusions, schedules, devices and current language rules
- [Google campaign conversion goals](providers/google-conversion-goals.md): custom goals and per-campaign goal settings across many campaigns
- [Microsoft offline conversions](providers/microsoft-offline-conversions.md): private imports, restatements, retractions and indexed processing receipts
- [Microsoft campaign and ad-group targeting](providers/microsoft-general-targeting.md): inherited settings, device percentages and schedule clocks
- [Apple campaign setup](apple-campaign-setup.md)
- [TikTok campaign and creative setup](tiktok-campaign-setup.md)
- [TikTok automated-rule inspection and native limits](providers/tiktok.md)
- [Reddit Business catalog access and configuration](providers/reddit-catalogs.md)
- [Reddit product views, set management and import diagnostics](providers/reddit-catalog-content.md)
- [Reddit feed management and private source handling](providers/reddit-catalog-feeds.md)
- [Spotify campaign drafts and media](spotify-campaign-setup.md)
- [Pinterest campaign hierarchy and previews](pinterest-campaign-setup.md)
- [X published creatives and ad associations](providers/x-posts.md)
- [Agent plugin](../plugins/adport/README.md)
- [Support](../SUPPORT.md) and [security reports](../SECURITY.md)

## Run or develop Cloud

[Create a free account](https://app.adport.dev/login?mode=signup) to try Adport Cloud in early access. Connection requirements vary by provider.

- [Local Cloud development](cloud/local-development.md)
- [Deployment model](cloud/deployment-model.md)
- [Hosted provider onboarding](providers/cloud-onboarding.md)
- [Account selection](cloud/account-selection.md) and [Meta Page selection](cloud/meta-page-selection.md)
- [Organizations and projects](cloud/organizations-and-projects.md)
- [Cloud pricing](cloud/pricing.md), [waitlist](cloud/waitlist.md), and [product analytics](cloud/product-analytics.md)

## Contribute and maintain

- [Contributing](../CONTRIBUTING.md) and [repository structure](maintainers/repository-structure.md)
- [Release process](maintainers/releasing.md)
- [GitHub releases and changelog](https://github.com/ynnickw/adport/releases)
- [Provider brand assets](maintainers/provider-brand-assets.md)
- [Generated provider pages](maintainers/website/provider-landing-pages.md) and [resource content](maintainers/website/resources-content.md)

Connector review guides live under [maintainers/connectors](maintainers/connectors/README.md). Dated test logs and original host captures are kept in its [archive](maintainers/connectors/archive/README.md), separately from current setup instructions. Generated screenshots and icon exports belong in ignored `artifacts/`.
