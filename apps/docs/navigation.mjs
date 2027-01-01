// The published pages, by area and in reading order. A Markdown file is only published when it is listed here.
// The first paragraph of a file is shown as its summary. `description` is used in search results and must be unique.
const page = (slug, source, label, description) => ({ slug, source, label, description });
const provider = (file, label, description) => page(`platforms/${file}`, `docs/providers/${file}.md`, label, description);

const adPlatforms = [
  { title: 'Google Ads', logo: 'google', pages: [
    provider('google-ads', 'Overview', 'Connect Google Ads through Adport Cloud or your own Google Cloud project, then report on it and change it from an assistant.'),
    provider('google-keywords', 'Keywords', 'Research keywords, set keyword landing pages and manage negative keyword lists in Google Ads.'),
    provider('google-assets', 'Assets and labels', 'Manage images, sitelinks, callouts and labels in a Google Ads account.'),
    provider('google-targeting', 'Targeting', 'Read and change the locations, languages, devices and ad schedule of a Google Ads campaign.'),
    provider('google-audiences', 'Audiences', 'Upload customer lists to Google Ads and observe, target or exclude audiences in your campaigns.'),
    provider('google-conversions', 'Conversions', 'Create and manage Google Ads conversion actions and check who owns the tracking.'),
    provider('google-conversion-goals', 'Conversion goals', 'Choose which conversion goals a Google Ads campaign optimizes for.'),
    provider('google-experiments', 'Experiments', 'Create, start and review Google Ads campaign experiments with an approval for every step.'),
    provider('google-performance-max', 'Performance Max', 'Create Performance Max campaigns and manage their asset groups, assets and brand settings.'),
    provider('google-change-history', 'Change history', 'See who changed what in a Google Ads account and when, including changes made outside Adport.'),
  ] },
  { title: 'Meta Ads', logo: 'meta', pages: [
    provider('meta-ads', 'Overview', 'Connect Facebook and Instagram ad accounts through Adport Cloud or your own Meta Business app.'),
    provider('meta-campaigns', 'Campaigns and ad sets', 'Set up Meta sales and lead campaigns, choose audience and dates, and copy, rename or delete campaigns and ad sets.'),
    provider('meta-ad-creation', 'Ads and previews', 'Create many Meta ads with one approval, let Meta pick the best mix, and see how an ad looks in the feed, in stories and in reels.'),
    provider('meta-audiences', 'Audiences', 'Create Meta website and lookalike audiences, upload customer lists and see where an audience is used.'),
    provider('meta-conversions', 'Custom conversions', 'Create and maintain Meta custom conversions and inspect their sources.'),
    provider('meta-server-events', 'Conversions from your server', 'Send store sales, phone orders and leads to Meta, and check how well Meta can use your events.'),
    provider('meta-ab-tests', 'A/B tests', 'Compare Meta campaigns, ad sets or ads in a test that shows each person only one version.'),
    provider('meta-change-history', 'Change history', 'See who changed what in a Meta ad account and when, including changes made outside Adport.'),
    provider('meta-app-campaigns', 'App campaigns', 'Set up Meta app promotion campaigns, including SKAdNetwork attribution.'),
  ] },
  { title: 'Microsoft Ads', logo: 'microsoft', pages: [
    provider('microsoft-ads', 'Overview', 'Connect Microsoft Advertising through Adport Cloud or your own app registration.'),
    provider('microsoft', 'Campaigns and creative', 'Ads, extensions, shared budgets, keyword planning and experiments in Microsoft Advertising.'),
    provider('microsoft-general-targeting', 'Targeting', 'Read and change campaign and ad group targeting in Microsoft Advertising.'),
    provider('microsoft-audiences', 'Audiences', 'Remarketing lists, customer lists and audience associations in Microsoft Advertising.'),
    provider('microsoft-conversions', 'Conversion goals', 'Create and manage conversion goals and UET tags in Microsoft Advertising.'),
    provider('microsoft-offline-conversions', 'Offline conversions', 'Import, restate and retract offline conversions in Microsoft Advertising.'),
    provider('microsoft-change-history', 'Change history', 'See who changed what in a Microsoft Advertising account and when, including changes made outside Adport.'),
  ] },
  { title: 'TikTok Ads', logo: 'tiktok', pages: [
    provider('tiktok-ads', 'Overview', 'Connect TikTok Ads through Adport Cloud or your own developer app and check the permissions it needs.'),
    provider('tiktok-campaign-setup', 'Campaigns and creative', 'Create TikTok campaigns, ad groups and ads, and manage their creative.'),
    provider('tiktok', 'Rules and Pixels', 'Manage TikTok automated rules and recover missing Pixel permissions.'),
    provider('tiktok-events', 'Conversions from your server', 'Send store sales, phone orders and leads to TikTok, and create the event sets they go to.'),
    provider('tiktok-custom-audiences', 'Custom audiences', 'Create TikTok custom audiences from customer files.'),
    provider('tiktok-audience-authoring', 'Rule and lookalike audiences', 'Build TikTok rule-based and lookalike audiences.'),
    provider('tiktok-audience-sharing', 'Audience sharing', 'Share a TikTok audience with another advertiser, or stop sharing it.'),
    provider('tiktok-catalog-lifecycle', 'Catalogs', 'Create and delete TikTok Business Center catalogs.'),
    provider('tiktok-catalog-products', 'Browse and import products', 'Inspect TikTok catalogs, build product sets and import products from a file.'),
    provider('tiktok-json-products', 'Catalog products', 'Add, update and delete TikTok catalog products with JSON.'),
    provider('tiktok-catalog-videos', 'Catalog videos', 'Manage the videos in a TikTok catalog for Video Shopping Ads.'),
    provider('tiktok-catalog-event-sources', 'Catalog event sources', 'Link app events and web Pixels to a TikTok catalog.'),
    provider('tiktok-change-history', 'Change history', 'See who changed what in a TikTok ad account and when, including changes made outside Adport.'),
  ] },
  { title: 'LinkedIn Ads', logo: 'linkedin', pages: [
    provider('linkedin', 'Overview', 'Connect LinkedIn Ads and see what an assistant can read and change.'),
    provider('linkedin-campaigns', 'Campaigns and targeting', 'Campaign groups, targeting, bids, budgets and saved audiences in LinkedIn Ads.'),
    provider('linkedin-creatives', 'Ads and media', 'Text ads, sponsored content, images, video and documents in LinkedIn Ads.'),
    provider('linkedin-lead-forms', 'Lead forms', 'Create LinkedIn lead forms and connect them to ads.'),
    provider('linkedin-audiences', 'Audiences', 'Upload customer lists to LinkedIn and use them in campaigns.'),
    provider('linkedin-conversions', 'Conversions', 'Set up LinkedIn conversion rules, inspect Insight Tags and send leads and sales.'),
    provider('linkedin-demographics', 'Demographic reports', 'Report on LinkedIn Ads by job title, industry, company size and other professional groups.'),
  ] },
  { title: 'Pinterest Ads', logo: 'pinterest', pages: [
    provider('pinterest', 'Overview', 'Connect Pinterest Ads, choose permissions and read conversion reports correctly.'),
    provider('pinterest-campaign-setup', 'Campaigns and ads', 'Create Pinterest campaigns, ad groups, ads and keywords.'),
    provider('pinterest-pins', 'Pins and media', 'Upload media, create original Pins and preview Pinterest ads.'),
    provider('pinterest-audiences', 'Audiences', 'Create Pinterest audiences and customer lists.'),
    provider('pinterest-budgets', 'Budgets', 'How fixed and average daily budgets work on Pinterest, and how Adport limits apply to them.'),
    provider('pinterest-catalogs', 'Catalogs and feeds', 'Read Pinterest catalogs and set up product feeds.'),
    provider('pinterest-catalog-items', 'Catalog items', 'Create, update and delete items in a Pinterest catalog.'),
    provider('pinterest-product-groups', 'Product groups', 'Select Pinterest catalog items with product groups.'),
    provider('pinterest-local-inventory', 'Local inventory', 'Manage stores and store inventory in a Pinterest retail catalog.'),
  ] },
  { title: 'Reddit Ads', logo: 'reddit', pages: [
    provider('reddit-ads', 'Overview', 'Connect Reddit Ads through Adport Cloud or your own developer app.'),
    provider('reddit-campaign-setup', 'Campaigns and creative', 'Manage Reddit campaigns, ad groups, ads, media and structured posts.'),
    provider('reddit-audiences', 'Audiences and measurement', 'Manage Reddit audiences, conversion measurement and detailed reports.'),
    provider('reddit-catalogs', 'Catalogs', 'Create and configure Reddit Business catalogs.'),
    provider('reddit-catalog-content', 'Products and sets', 'Manage products and product sets in a Reddit catalog and diagnose imports.'),
    provider('reddit-catalog-feeds', 'Feeds', 'Set up and maintain product feeds for a Reddit catalog.'),
    provider('reddit-change-history', 'Change history', 'See who changed what in a Reddit ad account and when, including changes made outside Adport.'),
  ] },
  { title: 'X Ads', logo: 'x', pages: [
    provider('x', 'Overview', 'Connect X Ads with an approved app and read its reports correctly.'),
    provider('x-campaigns', 'Line items and targeting', 'Create and change X line items, bids and targeting.'),
    provider('x-creatives', 'Creative and media', 'Draft posts, cards and media uploads for X Ads.'),
    provider('x-audiences', 'Audiences', 'Create X custom audiences and manage their members.'),
    provider('x-measurement', 'Conversion measurement', 'Read X conversion events, web tags and app reports.'),
    provider('x-posts', 'Posts', 'Publish X posts and promote them with an ad group.'),
    provider('x-scheduled-posts', 'Scheduled posts', 'Schedule X posts and connect them to ads.'),
    provider('x-reposts', 'Reposts', 'Promote another authorized user’s X post as a repost.'),
    provider('x-promoted-accounts', 'Promoted accounts', 'Promote an X profile to gain followers.'),
    provider('x-direct-media', 'Direct-media ads', 'Serve X Account Media as direct-media ads.'),
    provider('x-account-media', 'Account Media', 'See where X Account Media is used and delete it safely.'),
    provider('x-preroll-ctas', 'Preroll buttons', 'Create and edit call-to-action settings for X preroll ads.'),
  ] },
  { title: 'Snapchat Ads', logo: 'snapchat', pages: [
    provider('snapchat', 'Overview', 'Connect Snapchat Ads and see how Adport reads its reports.'),
    provider('snapchat-campaign-setup', 'Campaigns and creative', 'Create Snapchat campaigns, ad squads, creatives and audiences.'),
    provider('snapchat-change-history', 'Change history', 'See who changed what in a Snapchat ad account and when, including changes made outside Adport.'),
  ] },
  { title: 'Apple Ads', logo: 'apple', pages: [
    provider('apple-ads', 'Overview', 'Connect Apple Ads through Adport Cloud, or with an API user and your own key pair.'),
    provider('apple-campaign-setup', 'Campaigns and keywords', 'Create Apple Ads campaigns, ad groups, keywords and ads with an approval for each change.'),
  ] },
  { title: 'Spotify Ads', logo: 'spotify', pages: [
    provider('spotify', 'Overview', 'Connect Spotify Ads, run reports and control delivery.'),
    provider('spotify-campaign-setup', 'Campaign drafts', 'Build and publish Spotify campaign drafts with audio, image and video.'),
  ] },
  { title: 'OpenAI Ads', logo: 'openai', pages: [
    provider('openai', 'Overview', 'Connect OpenAI Ads and manage ads that appear in ChatGPT.'),
    provider('openai-change-history', 'Change history', 'See what changed in an OpenAI Ads account and when, including changes made outside Adport.'),
  ] },
  { title: 'Gravity', logo: 'gravity', pages: [
    provider('gravity', 'Overview', 'Connect Gravity and manage ads inside AI assistants and chat apps.'),
  ] },
  { title: 'eBay Ads', logo: 'ebay', pages: [
    provider('ebay', 'Overview', 'Connect eBay and manage Promoted Listings General and Priority campaigns.'),
  ] },
];

const analytics = [
  { title: 'GA4 and Search Console', logo: 'ga4', pages: [
    provider('google-analytics', 'Overview', 'Connect Google Analytics 4 and Google Search Console and query them from an assistant.'),
  ] },
  { title: 'Google Tag Manager', logo: 'gtm', pages: [
    provider('google-tag-manager', 'Overview', 'Connect Google Tag Manager, change tracking configuration and publish versions with approval.'),
  ] },
  { title: 'Matomo', logo: 'matomo', pages: [
    provider('matomo', 'Overview', 'Connect Matomo Cloud or a self-hosted Matomo site with a read-only token.'),
  ] },
  { title: 'PostHog', logo: 'posthog', pages: [
    provider('posthog', 'Overview', 'Connect PostHog Cloud or a self-hosted project and report on acquisition and goals.'),
  ] },
];

/** The tabs at the top of the site. Each area has its own sidebar. Groups with a logo are platforms: their first page is the overview. */
export const areas = [
  { title: 'Guides', groups: [
    { title: 'Get started', pages: [
      page('quick-start', 'docs/quick-start.md', 'Quick start', 'Connect an ad account and an AI assistant with Adport Cloud, or install the open-source CLI and run a first report.'),
      page('connect-an-assistant', 'docs/connect-an-assistant.md', 'Connect an assistant', 'Add the Adport MCP server to ChatGPT, Claude, Claude Code, Codex, Cursor or another client, and limit it to reports.'),
      page('concepts', 'docs/concepts.md', 'Key concepts', 'What projects, connections, tool profiles, previews and limits mean in Adport, on one page.'),
    ] },
    { title: 'Use Adport', pages: [
      page('approving-changes', 'docs/approving-changes.md', 'Approve changes', 'How an ad change is previewed, checked against your limits, approved and recorded, and which limits apply by default.'),
      page('weekly-briefing', 'docs/cloud/weekly-review.md', 'Performance comparison', 'Compare a date range with the previous period, review findings and check results after a change.'),
      page('project-brief', 'docs/cloud/project-brief.md', 'Project brief', 'Record goals, monthly budgets, rules and decisions for a client, follow the budget pace and let every assistant read them.'),
      page('alerts-and-reports', 'docs/cloud/alerts-and-reports.md', 'Alerts & reports', 'Set email alerts for spend, CPA and ROAS and schedule daily, weekly or monthly performance reports.'),
      page('send-conversions', 'docs/send-conversions.md', 'Send conversions', 'Send store sales, phone orders and leads from one CSV to TikTok, Snapchat, OpenAI, Spotify and other ad platforms.'),
      page('duplicate-campaigns', 'docs/duplicate-campaigns.md', 'Copy campaigns', 'Copy a campaign, ad group or ad on Google, Meta, TikTok, LinkedIn and other ad platforms. The copy starts paused, so you can change it first.'),
      page('customer-lists', 'docs/customer-lists.md', 'Customer lists', 'Upload your customers from one CSV to Google, Meta, Microsoft, TikTok and other ad platforms, and add, remove or replace people.'),
      page('projects-and-roles', 'docs/projects-and-roles.md', 'Projects and roles', 'Separate clients or brands into projects, and choose who can view reports or change ads.'),
      page('creative-media', 'docs/creative-media.md', 'Media library', 'Upload images and videos to a private project library and use them in ads on several platforms.'),
    ] },
    { title: 'Help', pages: [
      page('troubleshooting', 'docs/troubleshooting.md', 'Troubleshooting', 'Fix common problems with connections, missing accounts or tools, reports that differ and changes that did not finish.'),
    ] },
  ] },
  { title: 'Platforms', groups: [
    { title: 'Overview', pages: [page('platforms', 'docs/providers.md', 'All platforms', 'Every ad and analytics platform that works with Adport, and the two ways to connect one.')] },
    { title: 'Ad platforms', platforms: adPlatforms },
    { title: 'Analytics and tracking', platforms: analytics },
  ] },
  { title: 'Reference', groups: [
    { title: 'Command line', pages: [
      page('cli', 'docs/cli.md', 'CLI', 'Commands and options of the adport CLI: connections, reports, audits, limits, tools and the local MCP server.'),
    ] },
    { title: 'Data', pages: [
      page('reporting-semantics', 'docs/reporting-semantics.md', 'Report metrics', 'How Adport handles currencies, dates, attribution and missing metrics when it reports across ad platforms.'),
      page('platforms/website-analytics', 'docs/providers/website-analytics.md', 'Website analytics reports', 'The two read-only tools Adport uses for GA4, Matomo and PostHog, with examples.'),
    ] },
    { title: 'Tools', pages: [
      page('write-safety', 'docs/write-safety.md', 'Write safety', 'The exact preview, approval, policy and audit behavior behind every change made through Adport.'),
      page('creative-tools', 'docs/creative-tools.md', 'Creative tools', 'The tools that preview and edit ads on each platform, and what each one can change.'),
      page('native-api-tools', 'docs/native-api-tools.md', 'Native API tools', 'Call platform API endpoints that have no dedicated Adport tool, with the same preview and approval.'),
      page('self-hosting/mcp-http', 'docs/providers/mcp-http.md', 'Hosted MCP over HTTP', 'Requests, protocol versions and limits of the hosted Adport MCP endpoint.'),
    ] },
  ] },
  { title: 'Self-hosting', groups: [
    { title: 'On your machine', pages: [
      page('self-hosting', 'docs/self-hosting.md', 'Local CLI and MCP server', 'Run the Adport CLI and MCP server on your own machine, with your own credentials and no Adport account.'),
      page('self-hosting/deployment-model', 'docs/cloud/deployment-model.md', 'Compare the options', 'How the local CLI, the self-hosted dashboard and Adport Cloud differ in credentials, data and operation.'),
    ] },
    { title: 'Self-hosted dashboard', pages: [
      page('self-hosting/dashboard', 'docs/cloud/self-managed.md', 'Deploy the dashboard', 'Deploy the open-source Adport dashboard with Docker and your own Supabase.'),
      page('self-hosting/platform-setup', 'docs/providers/cloud-onboarding.md', 'Set up platform sign-in', 'Configure ad platform apps and OAuth for a hosted Adport installation.'),
    ] },
    { title: 'How it behaves', pages: [
      page('self-hosting/organizations', 'docs/cloud/organizations-and-projects.md', 'Organizations and projects', 'How tenancy, roles, invitations and assistant access behave in the Adport dashboard.'),
      page('self-hosting/account-selection', 'docs/cloud/account-selection.md', 'Account selection', 'How ad accounts are discovered, selected and released after a platform sign-in.'),
      page('self-hosting/meta-pages', 'docs/cloud/meta-page-selection.md', 'Meta Page selection', 'How Facebook Pages are granted to a project separately from ad accounts.'),
    ] },
  ] },
  { title: 'Contributing', groups: [
    { title: 'Develop', pages: [
      page('contributing', 'CONTRIBUTING.md', 'Contributing', 'Set up the Adport repository, run the checks and open a pull request.'),
      page('contributing/add-a-platform', 'docs/adding-a-provider.md', 'Add an ad platform', 'Build a provider package for a new ad platform, with tests and documentation.'),
      page('contributing/local-development', 'docs/cloud/local-development.md', 'Dashboard development', 'Run the Adport dashboard, Supabase and the integration tests on your machine.'),
    ] },
    { title: 'Project', pages: [
      page('contributing/roadmap', 'docs/roadmap.md', 'Roadmap', 'The direction of the Adport project, without promised dates.'),
      page('contributing/licensing', 'docs/licensing.md', 'Licensing', 'Which parts of Adport are Apache-2.0, which are AGPL-3.0, and what that means for you.'),
      page('contributing/security', 'SECURITY.md', 'Security policy', 'Report a vulnerability in Adport privately.'),
    ] },
  ] },
];

/** Every group with its pages, without the areas. */
export const navigation = areas.flatMap(area => area.groups.flatMap(group => group.platforms ?? [group]).map(group => ({ ...group, area: area.title })));

// Operator notes that the first docs site published. They stay on GitHub, so their old links go there.
export const movedToGitHub = ['docs/cloud/business-checkout.md', 'docs/cloud/pricing.md', 'docs/cloud/product-analytics.md', 'docs/cloud/waitlist.md'];
