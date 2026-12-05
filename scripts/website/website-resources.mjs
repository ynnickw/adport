import { aiArticles } from './resource-content/ai-ads.mjs';
import { optimizationArticles } from './resource-content/optimization.mjs';
import { agencyArticles } from './resource-content/agencies.mjs';
import { claudeArticles } from './resource-content/claude-connections.mjs';
import { chatgptArticles } from './resource-content/chatgpt-connections.mjs';
import { marketingAnalyticsArticles } from './resource-content/marketing-analytics.mjs';
import { matomoArticles } from './resource-content/matomo-analytics.mjs';
import { gravityArticles } from './resource-content/gravity-advertising.mjs';
import { metaReportingArticles } from './resource-content/meta-reporting.mjs';
import { paidSearchArticles } from './resource-content/paid-search.mjs';
import { appleAcquisitionArticles } from './resource-content/apple-acquisition.mjs';
import { ebayArticles } from './resource-content/ebay-advertising.mjs';
import { keywordResearchArticles } from './resource-content/keyword-research.mjs';
export { sources } from './resource-content/shared.mjs';

export const published = '2026-11-01';
export const workflowClusters = [
  {
    slug: 'ebay-promoted-listings', title: 'eBay Promoted Listings',
    audience: 'For marketplace sellers', task: 'Work out what your eBay ads cost per sale', providers: ['ebay'],
    description: 'Compare General and Priority ads, check marketplace eligibility, and see what you paid for attributed eBay sales.',
    intro: 'Start with an eligible eBay marketplace and an existing listing. Decide how much margin you can spend to promote it, then use Seller Hub and your assistant to check what the ads brought in.',
    firstReport: 'Where hosted eBay access is enabled, connect your seller account and read a campaign report for one marketplace.',
    keywords: ['eBay Promoted Listings', 'eBay General vs Priority', 'eBay Ads reporting', 'eBay Ads MCP'],
  },
  {
    slug: 'keyword-research', title: 'Keyword research for SEO and paid search',
    audience: 'For SEO and paid search teams', task: 'Find keywords worth a landing page', providers: ['google'],
    description: 'Compare Google Keyword Planner estimates with the queries and pages already earning impressions in Search Console. Choose which page to improve or create.',
    intro: 'A search estimate tells you how often people look for something. Your Search Console property tells you which of those searches already bring your site into view. Put both reports beside the page a visitor needs, then decide whether to improve a guide, send buyers to a product page or leave the term alone.',
    firstReport: 'Connect Google Ads and a Search Console property to your Adport project, then ask your assistant to map a shortlist of keywords to pages.',
  },
  {
    slug: 'meta-ads-reporting', title: 'Meta Ads creative reporting',
    audience: 'For paid social teams', task: 'Decide which Meta ad to refresh', providers: ['meta'],
    description: 'Compare ad frequency, link clicks and purchases across Facebook and Instagram before briefing your designer.',
    intro: 'When a Meta ad stops bringing in purchases, the buyer and the designer need to know where response changed. Use Adport to inspect the ad and its delivery in your AI assistant. Start with a creative fatigue check or look up where Facebook and Instagram actually showed the ad.',
    firstReport: 'Connect a Meta ad account on the free plan and compare two weeks of delivery for one ad set.',
  },
  {
    slug: 'paid-search-reporting', title: 'Paid search reporting',
    audience: 'For paid search teams', task: 'Compare Google and Microsoft Ads', providers: ['google', 'microsoft'],
    description: 'Compare Google and Microsoft Ads spend, review search terms and see how Microsoft buys and reports search ads on DuckDuckGo.',
    intro: 'Trace weekly search spend to the campaigns and queries behind it. Use Adport to read Google Ads and Microsoft Advertising in one conversation. If you buy search ads that can appear on DuckDuckGo, start with the Microsoft ad group’s distribution settings and check which publishers Microsoft identifies in reporting.',
    firstReport: 'Connect your search accounts on the free plan and ask which campaigns explain this week’s change in spend.',
  },
  {
    slug: 'apple-ads-for-app-developers', title: 'Apple Ads for app developers',
    audience: 'For app developers', task: 'Find what an App Store download costs', providers: ['apple'],
    description: 'Measure the cost of a first download, find useful App Store search terms and plan a paused Apple Ads campaign.',
    intro: 'If you build an iOS app and run your own ads, start with one app in one storefront. Ask your AI assistant what you spent per first download, which searches found the app, or what a first search results campaign would look like. Each guide starts from the Apple Ads data you need for that decision.',
    firstReport: 'Connect an Apple Ads account and run a read-only report for one app and storefront on the free plan.',
  },
];
export const clusters = [
  ...workflowClusters,
  {
    slug: 'matomo-analytics', title: 'Matomo analytics for marketing teams',
    description: 'Use Matomo marketing analytics to track campaign tags, compare landing-page goals and calculate cost per lead from ad spend. Includes a worked example.',
    intro: 'Use Matomo campaign tracking to follow a visit from a tagged link to a demo request. With Matomo Cloud or a self-hosted site, you can compare entry pages, read goal completions in ChatGPT or Claude and match those results to ad spend.',
    firstReport: 'Connect one Matomo site, choose a goal and ask which campaigns brought visitors who completed it.',
    keywords: ['Matomo MCP', 'Matomo ChatGPT integration', 'Matomo campaign tracking', 'Matomo landing page conversions'],
  },
  {
    slug: 'gravity-ai-advertising', title: 'Gravity advertising in AI chat apps', providers: ['gravity'],
    description: 'Plan contextual Gravity Ads in AI chat apps, test conversion tracking and calculate campaign CPC and cost per booking with a worked example.',
    intro: 'Gravity Ads places contextual advertising inside participating AI chat apps. Set up a campaign around a customer’s buying question, verify that a conversion reaches Gravity and use a dated campaign report to decide whether the test earned its budget.',
    firstReport: 'Connect a Gravity advertiser with read access and ask for spend, clicks and conversions over the last seven complete days.',
    keywords: ['Gravity Ads MCP', 'advertise in AI chat apps', 'Gravity Ads campaign reporting', 'Gravity conversion tracking'],
  },
  { slug: 'connect-ads-to-claude', title: 'Connect ads to Claude', description: 'Connect Google, Meta, TikTok, Snapchat, LinkedIn, Microsoft, and Reddit Ads to Claude or Claude Code with MCP.', intro: 'Choose your advertising platform for the account setup, Claude Code commands, and a useful first report. Start with the shared MCP setup if you manage several platforms, then follow the guide for the metrics and permissions that matter to your account.', keywords: ['connect Google Ads to Claude', 'connect Meta Ads to Claude', 'connect Snapchat Ads to Claude Code', 'Claude Code ads'] },
  { slug: 'connect-ads-to-chatgpt', title: 'Connect ads to ChatGPT', description: 'Connect Google, Meta, TikTok, Snapchat, LinkedIn, and Microsoft Ads to ChatGPT with an MCP plugin and OAuth.', intro: 'Install Adport in ChatGPT, authorize the right client project, and verify the advertising accounts available to your conversation. Start with the shared plugin setup, then choose a provider guide for useful reporting prompts, measurement checks, and troubleshooting.', keywords: ['connect ad accounts to ChatGPT', 'Google Ads ChatGPT', 'Facebook Ads ChatGPT', 'Snapchat Ads ChatGPT', 'ChatGPT MCP advertising'] },
  { slug: 'ai-ad-management', title: 'AI ad management', description: 'Connect AI assistants to real advertising accounts and build a useful review workflow.', intro: 'An AI assistant is more useful when it can work with the account you mean. These guides start with project scope and authorization, then show how to ask grounded questions and review exact changes. Choose your preferred client, verify a small read, and build the same repeatable process around it.', keywords: ['Google Ads MCP server', 'Claude Google Ads', 'Google Ads ChatGPT', 'Codex Google Ads'] },
  { slug: 'google-ads-optimization', title: 'Google Ads optimization', description: 'Audit measurement, review search intent, and keep spending aligned with the plan.', intro: 'A useful account review starts with reliable measurement and a clear business question. Work through the audit before making isolated changes. Then use the search-term and budget-pacing guides to investigate specific issues, record the evidence, and choose a small action you can verify.', keywords: ['Google Ads audit checklist', 'Google Ads negative keywords', 'Google Ads budget pacing'] },
  { slug: 'marketing-analytics', title: 'Marketing analytics with MCP', description: 'Connect Matomo, PostHog, GA4 or Google Search Console to your AI assistant. Find which campaigns bring visitors and what they do on your site.', intro: 'Measure what happens before and after someone reaches your site. Use Search Console for organic queries, GA4 or Matomo for website acquisition, and PostHog for product conversion events. Match those results to spend from your ad platform. Choose the guide for the property and the question you want to investigate.' },
  { slug: 'agency-operations', title: 'Agency operations', description: 'Keep clients separate, give people the right access, and report numbers they can use.', intro: 'A repeatable agency process needs clear client boundaries as much as useful reports. Organize projects, assign the right people, and keep commercial approval alongside exact advertising previews. These guides connect the permission model to the day-to-day work of client reporting and decision-making.', keywords: ['agency ad management', 'Google Ads read only access', 'CPA vs ROAS'] },
];
export const articles = [...keywordResearchArticles, ...metaReportingArticles, ...paidSearchArticles, ...appleAcquisitionArticles, ...claudeArticles, ...chatgptArticles, ...aiArticles, ...optimizationArticles, ...marketingAnalyticsArticles, ...agencyArticles, ...matomoArticles, ...gravityArticles, ...ebayArticles];
export const articlesInCluster = slug => articles.filter(article => article.cluster === slug || article.relatedClusters?.includes(slug));
