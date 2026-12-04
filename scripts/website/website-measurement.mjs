import { escape } from './resource-content/shared.mjs';

export const analyticsIntegrations = [
  { name: 'Google Analytics 4', asset: 'ga4.png', href: '/resources/google-analytics-mcp',
    purpose: 'Website acquisition, ecommerce and key events by campaign.' },
  { name: 'Matomo', asset: 'matomo.png', href: '/resources/matomo-analytics',
    purpose: 'Website traffic and goals on Matomo Cloud or your own server.' },
  { name: 'PostHog', asset: 'posthog.svg', href: '/resources/posthog-analytics-mcp',
    purpose: 'Product signups, trials and other conversion events by acquisition campaign.' },
  { name: 'Google Search Console', asset: 'gsc.png', href: '/resources/google-search-console-mcp',
    purpose: 'Organic Google Search queries, impressions and clicks by page.' },
  { name: 'Google Tag Manager', asset: 'gtm.svg', href: 'https://github.com/ynnickw/adport/tree/main/packages/gtm',
    purpose: 'Inspect the tags, triggers and variables that collect your data.' },
];

export const measurementSection = () => `<section class="measurement-integrations" id="analytics-integrations" aria-labelledby="analytics-integrations-title">
  <div class="section-intro">
    <h2 id="analytics-integrations-title">Analytics &amp; tracking integrations</h2>
    <p>See where traffic comes from, what visitors do next and how your tracking is configured.</p>
  </div>
  <ul class="measurement-grid">${analyticsIntegrations.map(({ name, asset, href, purpose }) => `
    <li><a href="${escape(href)}"><img src="/media/brands/${asset}" width="32" height="32" alt="" loading="lazy" />
      <strong>${escape(name)}</strong><span>${escape(purpose)}</span></a></li>`).join('')}
  </ul>
</section>`;
