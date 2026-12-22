// The published pages, in reading order. A Markdown file is only published when it is listed here.
// `section` publishes one H2 of a longer file as its own page. `description` replaces the first paragraph in search results.
const page = (slug, source, label, description, section) => ({ slug, source, label, description, section });
const provider = (file, label, description) => page(`platforms/${file}`, `docs/providers/${file}.md`, label, description);
const connection = (slug, label, section, description) => page(`platforms/${slug}`, 'docs/providers.md', label, description, section);

export const navigation = [
  { title: 'Get started', pages: [
    page('quick-start', 'docs/quick-start.md', 'Quick start', 'Connect an ad account and an AI assistant with Adport Cloud, or install the open-source CLI and run a first report.'),
    page('connect-an-assistant', 'docs/connect-an-assistant.md', 'Connect an assistant', 'Add the Adport MCP server to ChatGPT, Claude, Claude Code, Codex, Cursor or another client, and limit it to reports.'),
    page('approving-changes', 'docs/approving-changes.md', 'Approve changes', 'How an ad change is previewed, checked against your limits, approved and recorded, and which limits apply by default.'),
    page('projects-and-roles', 'docs/projects-and-roles.md', 'Projects and roles', 'Separate clients or brands into projects, and choose who can view reports or change ads.'),
    page('weekly-briefing', 'docs/cloud/weekly-review.md', 'Weekly briefing', 'Compare the last seven days with the seven before, review findings and check results after a change.'),
    page('alerts-and-reports', 'docs/cloud/alerts-and-reports.md', 'Alerts & reports', 'Set email alerts for spend, CPA and ROAS and schedule daily, weekly or monthly performance reports.'),
  ] },
  { title: 'Reference', pages: [
    page('cli', 'docs/cli.md', 'CLI', 'Commands and options of the adport CLI: connections, reports, audits, limits, tools and the local MCP server.'),
    page('reporting-semantics', 'docs/reporting-semantics.md', 'Reporting semantics', 'How Adport handles currencies, dates, attribution and missing metrics when it reports across ad platforms.'),
    page('write-safety', 'docs/write-safety.md', 'Write safety contract', 'The exact preview, approval, policy and audit behavior behind every change made through Adport.'),
    page('creative-media', 'docs/creative-media.md', 'Creative and media', 'Upload private project media, preview creatives and edit ads through the shared Adport tools.'),
  ] },
  { title: 'Platforms', pages: [
    page('platforms', 'docs/providers.md', 'All platforms', 'What each ad platform needs before you connect it with your own credentials, and how far each integration is tested.'),
  ] },
  { title: 'Google Ads', collapsed: true, pages: [
    connection('google-ads', 'Connect Google Ads', 'Google Ads', 'Connect Google Ads with your own Google Cloud project, then use keyword planning, shared assets, labels and negatives.'),
    provider('google-targeting', 'Targeting', 'Read and change the locations, languages, devices and ad schedule of a Google Ads campaign.'),
    provider('google-conversions', 'Conversions', 'Create and manage Google Ads conversion actions and check who owns the tracking.'),
    provider('google-conversion-goals', 'Conversion goals', 'Choose which conversion goals a Google Ads campaign optimizes for.'),
    provider('google-experiments', 'Experiments', 'Create, start and review Google Ads campaign experiments with an approval for every step.'),
    provider('google-performance-max', 'Performance Max', 'Create Performance Max campaigns and manage their asset groups, assets and brand settings.'),
  ] },
  { title: 'Meta Ads', collapsed: true, pages: [
    connection('meta-ads', 'Connect Meta Ads', 'Meta Ads', 'Connect Facebook and Instagram ad accounts with a Meta Business app and a system-user token.'),
    provider('meta-audiences', 'Audiences', 'List, create and share Meta custom and lookalike audiences.'),
    provider('meta-conversions', 'Custom conversions', 'Create and maintain Meta custom conversions and inspect their sources.'),
    provider('meta-app-campaigns', 'App campaigns', 'Set up Meta app promotion campaigns, including SKAdNetwork attribution.'),
  ] },
  { title: 'TikTok Ads', collapsed: true, pages: [
    connection('tiktok-ads', 'Connect TikTok Ads', 'TikTok Ads', 'Connect TikTok Ads with your own developer app and check the permissions it needs.'),
    provider('tiktok-campaign-setup', 'Campaigns and creative', 'Create TikTok campaigns, ad groups and ads, and manage their creative.'),
    provider('tiktok', 'Automated rules and Pixels', 'Manage TikTok automated rules and Pixels, and recover missing Pixel permissions.'),
    provider('tiktok-custom-audiences', 'Custom audiences', 'Create TikTok custom audiences from customer files.'),
    provider('tiktok-audience-authoring', 'Rule and lookalike audiences', 'Build TikTok rule-based and lookalike audiences.'),
    provider('tiktok-audience-sharing', 'Audience sharing', 'Share a TikTok audience with another advertiser, or stop sharing it.'),
    provider('tiktok-catalog-lifecycle', 'Catalogs', 'Create and delete TikTok Business Center catalogs.'),
    provider('tiktok-catalog-event-sources', 'Catalog event sources', 'Link app events and web Pixels to a TikTok catalog.'),
    provider('tiktok-catalog-videos', 'Catalog videos', 'Manage the videos in a TikTok catalog for Video Shopping Ads.'),
    provider('tiktok-json-products', 'Catalog products', 'Add, update and delete TikTok catalog products with JSON.'),
  ] },
  { title: 'Microsoft Ads', collapsed: true, pages: [
    connection('microsoft-ads', 'Connect Microsoft Ads', 'Microsoft Advertising', 'Connect Microsoft Advertising with your own app registration and developer token.'),
    provider('microsoft', 'Campaign workflows', 'Images, extensions, responsive search ads and other Microsoft Advertising workflows.'),
    provider('microsoft-general-targeting', 'Targeting', 'Read and change campaign and ad group targeting in Microsoft Advertising.'),
    provider('microsoft-offline-conversions', 'Offline conversions', 'Import, restate and retract offline conversions in Microsoft Advertising.'),
  ] },
  { title: 'Pinterest Ads', collapsed: true, pages: [
    provider('pinterest', 'Connect Pinterest Ads', 'Connect Pinterest Ads with your own developer app and choose the permissions to request.'),
    provider('pinterest-campaign-setup', 'Campaigns and creative', 'Create Pinterest campaigns, ad groups and ads, and preview their creative.'),
    provider('pinterest-budgets', 'Budgets', 'How fixed and average daily budgets work on Pinterest, and how Adport limits apply to them.'),
    provider('pinterest-catalog-items', 'Catalog items', 'Create, update and delete items in a Pinterest catalog.'),
    provider('pinterest-product-groups', 'Product groups', 'Select Pinterest catalog items with product groups.'),
    provider('pinterest-local-inventory', 'Local inventory', 'Manage stores and store inventory in a Pinterest retail catalog.'),
  ] },
  { title: 'Reddit Ads', collapsed: true, pages: [
    connection('reddit-ads', 'Connect Reddit Ads', 'Reddit Ads', 'Connect Reddit Ads with your own developer app.'),
    provider('reddit-campaign-setup', 'Campaigns and creative', 'Manage Reddit campaigns, ad groups, ads and structured posts.'),
    provider('reddit-catalogs', 'Catalogs', 'Create and configure Reddit Business catalogs.'),
    provider('reddit-catalog-content', 'Products and sets', 'Manage products and product sets in a Reddit catalog and diagnose imports.'),
    provider('reddit-catalog-feeds', 'Feeds', 'Set up and maintain product feeds for a Reddit catalog.'),
  ] },
  { title: 'X Ads', collapsed: true, pages: [
    provider('x', 'Connect X Ads', 'Connect X Ads with an approved app and manage campaigns, line items, targeting and analytics.'),
    provider('x-posts', 'Posts', 'Publish X posts and promote them with an ad group.'),
    provider('x-scheduled-posts', 'Scheduled posts', 'Schedule X posts and connect them to ads.'),
    provider('x-reposts', 'Reposts', 'Promote another authorized user’s X post as a repost.'),
    provider('x-promoted-accounts', 'Promoted accounts', 'Promote an X profile to gain followers.'),
    provider('x-direct-media', 'Direct-media ads', 'Serve X Account Media as direct-media ads.'),
    provider('x-account-media', 'Account Media', 'See where X Account Media is used and delete it safely.'),
    provider('x-preroll-ctas', 'Preroll buttons', 'Create and edit call-to-action settings for X preroll ads.'),
  ] },
  { title: 'More ad platforms', collapsed: true, pages: [
    connection('apple-ads', 'Connect Apple Ads', 'Apple Ads', 'Connect Apple Ads with an API user, a key pair and your organization.'),
    provider('apple-campaign-setup', 'Apple Ads campaigns', 'Create Apple Ads campaigns, ad groups, keywords and ads with an approval for each change.'),
    provider('linkedin', 'LinkedIn Ads', 'Connect LinkedIn Ads and manage campaigns, targeting, bids and creatives.'),
    provider('snapchat', 'Snapchat Ads', 'Connect Snapchat Ads and see which Marketing API features Adport covers.'),
    provider('snapchat-campaign-setup', 'Snapchat Ads campaigns', 'Create Snapchat campaigns, ad squads, creatives and audiences.'),
    provider('spotify', 'Spotify Ads', 'Connect Spotify Ads, run reports and control delivery.'),
    provider('spotify-campaign-setup', 'Spotify Ads drafts', 'Build and publish Spotify campaign drafts with audio, image and video.'),
    provider('openai', 'OpenAI Ads', 'Connect OpenAI Ads and manage ads that appear in ChatGPT.'),
    provider('gravity', 'Gravity', 'Connect Gravity and manage ads inside AI assistants and chat apps.'),
    provider('ebay', 'eBay Ads', 'Connect eBay and manage Promoted Listings General and Priority campaigns.'),
  ] },
  { title: 'Analytics and tracking', collapsed: true, pages: [
    provider('website-analytics', 'Website analytics', 'The two read-only tools Adport uses for GA4, Matomo and PostHog, with examples.'),
    provider('google-analytics', 'GA4 and Search Console', 'Connect Google Analytics 4 and Google Search Console and query them from an assistant.'),
    provider('matomo', 'Matomo', 'Connect Matomo Cloud or a self-hosted Matomo site with a read-only token.'),
    provider('posthog', 'PostHog', 'Connect PostHog Cloud or a self-hosted project and report on acquisition and goals.'),
    page('platforms/google-tag-manager', 'packages/gtm/README.md', 'Google Tag Manager', 'Connect Google Tag Manager, change tracking configuration and publish versions with approval.'),
  ] },
  { title: 'Run it yourself', pages: [
    page('self-hosting', 'docs/self-hosting.md', 'Local CLI and MCP server', 'Run the Adport CLI and MCP server on your own machine, with your own credentials and no Adport account.'),
    page('self-hosting/dashboard', 'docs/cloud/self-managed.md', 'Self-hosted dashboard', 'Deploy the open-source Adport dashboard with Docker and your own Supabase.'),
    page('self-hosting/deployment-model', 'docs/cloud/deployment-model.md', 'Deployment model', 'How the local CLI, the self-hosted dashboard and Adport Cloud differ in credentials, data and operation.'),
    page('self-hosting/platform-setup', 'docs/providers/cloud-onboarding.md', 'Hosted platform setup', 'Configure ad platform apps and OAuth for a hosted Adport installation.'),
    page('self-hosting/organizations', 'docs/cloud/organizations-and-projects.md', 'Organizations and projects', 'How tenancy, roles, invitations and assistant access behave in the Adport dashboard.'),
    page('self-hosting/account-selection', 'docs/cloud/account-selection.md', 'Account selection', 'How ad accounts are discovered, selected and released after a platform sign-in.'),
    page('self-hosting/meta-pages', 'docs/cloud/meta-page-selection.md', 'Meta Page selection', 'How Facebook Pages are granted to a project separately from ad accounts.'),
    page('self-hosting/mcp-http', 'docs/providers/mcp-http.md', 'Hosted MCP over HTTP', 'Requests, protocol versions and limits of the hosted Adport MCP endpoint.'),
  ] },
  { title: 'Contribute', pages: [
    page('contributing', 'CONTRIBUTING.md', 'Contributing', 'Set up the Adport repository, run the checks and open a pull request.'),
    page('contributing/add-a-platform', 'docs/adding-a-provider.md', 'Add an ad platform', 'Build a provider package for a new ad platform, with tests and documentation.'),
    page('contributing/local-development', 'docs/cloud/local-development.md', 'Dashboard development', 'Run the Adport dashboard, Supabase and the integration tests on your machine.'),
    page('contributing/roadmap', 'ROADMAP.md', 'Roadmap', 'The direction of the Adport project, without promised dates.'),
    page('contributing/licensing', 'docs/licensing.md', 'Licensing', 'Which parts of Adport are Apache-2.0, which are AGPL-3.0, and what that means for you.'),
    page('contributing/security', 'SECURITY.md', 'Security policy', 'Report a vulnerability in Adport privately.'),
  ] },
];

// Operator notes that the first docs site published. They stay on GitHub, so their old links go there.
export const movedToGitHub = ['docs/cloud/annual-billing.md', 'docs/cloud/business-checkout.md', 'docs/cloud/pricing.md', 'docs/cloud/product-analytics.md', 'docs/cloud/waitlist.md'];
