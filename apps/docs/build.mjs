// Builds the documentation site as Vercel Build Output (https://vercel.com/docs/build-output-api).
// DOCS_ORIGIN sets the address used in canonical links and the sitemap.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PROVIDER_LOGOS } from '../../packages/mcp/src/ui/provider-logos.ts';
import { icon } from './icons.mjs';
import { escapeHtml, linkResolver, plainText, readTokens, render } from './markdown.mjs';
import { movedToGitHub, navigation } from './navigation.mjs';

const here = import.meta.dirname;
const root = path.resolve(here, '../..');
const output = path.join(here, '.vercel/output');
const site = path.join(output, 'static');
const origin = new URL(process.env.DOCS_ORIGIN || 'https://docs.adport.dev').origin;
const website = 'https://www.adport.dev';
const app = 'https://app.adport.dev';
const repository = 'https://github.com/ynnickw/adport';
const homeDescription = 'Connect ad accounts and AI assistants to Adport, preview and approve changes, and look up every platform, command and limit.';

const aliases = {
  'README.md': repository,
  'README.md#quick-start': '/quick-start',
  'README.md#connect-an-ai-agent': '/connect-an-assistant',
  'docs/README.md': '/',
};

const read = file => readFileSync(path.join(root, file), 'utf8');
const pages = navigation.flatMap(group => group.pages.map(page => ({ ...page, group: group.title })));
for (const page of pages) {
  const split = pages.filter(other => other.source === page.source && other.section).map(other => other.section);
  const parsed = readTokens(read(page.source), { section: page.section, split });
  if (!parsed.title) throw new Error(`${page.source} has no title`);
  Object.assign(page, parsed, { title: page.section ? page.label : parsed.title });
}
for (const page of pages) {
  Object.assign(page, render(page.tokens, linkResolver({ source: page.source, pages, aliases, repository })));
}

const logoTiles = {
  google: '#fff', meta: '#fff', microsoft: '#fff', tiktok: '#fff', apple: '#fff', ebay: '#fff', ga4: '#fff', gsc: '#fff', matomo: '#fff', posthog: '#fff', gtm: '#fff',
  reddit: '#ff4500', snapchat: '#fffc00', pinterest: '#e60023', spotify: '#1ed760', linkedin: '#0a66c2', openai: '#111', x: '#111', gravity: '#111',
};
// The logos carry inline styles, which the content security policy blocks. Their color attributes do the same job.
const logo = name => `<span class="logo logo-${name}">${PROVIDER_LOGOS[name].replace(/ style="[^"]*"/g, '')}</span>`;
const platforms = [
  ['google', 'Google Ads', 'google-ads'], ['meta', 'Meta Ads', 'meta-ads'], ['microsoft', 'Microsoft Ads', 'microsoft-ads'], ['tiktok', 'TikTok Ads', 'tiktok-ads'],
  ['linkedin', 'LinkedIn Ads', 'linkedin'], ['pinterest', 'Pinterest Ads', 'pinterest'], ['reddit', 'Reddit Ads', 'reddit-ads'], ['x', 'X Ads', 'x'],
  ['snapchat', 'Snapchat Ads', 'snapchat'], ['apple', 'Apple Ads', 'apple-ads'], ['spotify', 'Spotify Ads', 'spotify'], ['openai', 'OpenAI Ads', 'openai'],
  ['gravity', 'Gravity', 'gravity'], ['ebay', 'eBay Ads', 'ebay'],
];
const sources = [
  ['ga4', 'Google Analytics 4', 'google-analytics'], ['gsc', 'Search Console', 'google-analytics'], ['gtm', 'Google Tag Manager', 'google-tag-manager'], ['matomo', 'Matomo', 'matomo'], ['posthog', 'PostHog', 'posthog'],
];
// Links to the sections of docs/providers.md that became pages keep working: their old anchors are the ids here.
const logoGrid = (items, anchors) => `<ul class="logo-grid">${items.map(([name, label, slug]) => {
  const page = pages.find(item => item.slug === `platforms/${slug}`);
  if (!page) throw new Error(`Unknown platform page: ${slug}`);
  return `<li${anchors && page.section ? ` id="${page.rootId}"` : ''}><a href="/${page.slug}">${logo(name)}${escapeHtml(label)}</a></li>`;
}).join('')}</ul>`;

const overview = pages.find(page => page.slug === 'platforms');
overview.html = `${logoGrid(platforms, true)}\n${overview.html}`;

const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 10);
const css = readFileSync(path.join(here, 'assets/docs.css'), 'utf8')
  + Object.entries(logoTiles).map(([name, color]) => `.logo-${name}{background:${color}}`).join('') + '\n';
const script = readFileSync(path.join(here, 'assets/docs.js'), 'utf8');

const sidebar = current => navigation.map(group => {
  const links = `<ul>${group.pages.map(page => `<li><a href="/${page.slug}"${page.slug === current ? ' aria-current="page"' : ''}>${escapeHtml(page.label)}</a></li>`).join('')}</ul>`;
  if (!group.collapsed) return `<section><h2>${escapeHtml(group.title)}</h2>${links}</section>`;
  const open = group.pages.some(page => page.slug === current);
  return `<details${open ? ' open' : ''}><summary>${escapeHtml(group.title)}${icon('caret-right')}</summary>${links}</details>`;
}).join('\n');

function document({ slug, title, heading = title, description, body, toc = '', structured, index = true, className = '' }) {
  const url = `${origin}/${slug}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
${index ? `<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${url}">
<meta property="og:site_name" content="Adport Docs">
<meta property="og:type" content="${slug ? 'article' : 'website'}">
<meta property="og:title" content="${escapeHtml(heading)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${origin}/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': structured }).replace(/</g, '\\u003c')}</script>` : '<meta name="robots" content="noindex">'}
<meta name="theme-color" content="#f7f7f5">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/overpass-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/docs.css?v=${hash(css)}">
<script src="/docs.js?v=${hash(script)}" defer></script>
</head>
<body${className ? ` class="${className}"` : ''}>
<a class="skip" href="#content">Skip to content</a>
<header class="top">
<button type="button" class="menu" aria-expanded="false" aria-controls="sidebar" aria-label="Browse the docs" hidden>${icon('list')}${icon('x')}</button>
<a class="brand" href="/">adport<span class="dot" aria-hidden="true">.</span> <span class="docs">Docs</span></a>
<div class="search" role="search" hidden>
${icon('magnifying-glass')}
<input id="search" type="search" placeholder="Search the docs" aria-label="Search the docs" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="false" aria-controls="results" aria-autocomplete="list">
<kbd aria-hidden="true">/</kbd>
<div class="results" hidden><ul id="results" role="listbox" aria-label="Search results"></ul><p role="status"></p></div>
</div>
<nav class="links" aria-label="Adport">
<a href="${website}">Website</a>
<a href="${repository}">GitHub</a>
<a class="open-app" href="${app}">Open Adport</a>
</nav>
</header>
<div class="layout">
<nav id="sidebar" class="sidebar" aria-label="Documentation">
${sidebar(slug)}
</nav>
<main id="content">
${body}
</main>
${toc}
</div>
</body>
</html>
`;
}

const publisher = { '@type': 'Organization', '@id': `${website}/#organization`, name: 'Adport', url: `${website}/` };
const websiteNode = { '@type': 'WebSite', '@id': `${origin}/#website`, name: 'Adport Docs', url: `${origin}/`, inLanguage: 'en', publisher };

rmSync(output, { recursive: true, force: true });
mkdirSync(site, { recursive: true });
const write = (file, content) => {
  mkdirSync(path.dirname(path.join(site, file)), { recursive: true });
  writeFileSync(path.join(site, file), content);
};

for (const [position, page] of pages.entries()) {
  const contents = page.headings.filter(heading => heading.depth === 2 || heading.depth === 3);
  const listed = contents.length > 16 ? contents.filter(heading => heading.depth === 2) : contents;
  const toc = listed.length > 1 ? `<nav class="toc" aria-labelledby="toc-title"><h2 id="toc-title">On this page</h2><ul>${listed.map(heading => `<li class="depth-${heading.depth}"><a href="#${heading.id}">${escapeHtml(heading.text)}</a></li>`).join('')}</ul></nav>` : '';
  const step = (other, rel, label) => other ? `<a rel="${rel}" class="${rel}" href="/${other.slug}"><small>${label}</small><span>${rel === 'prev' ? icon('arrow-left') : ''}${escapeHtml(other.label)}${rel === 'next' ? icon('arrow-right') : ''}</span></a>` : '';
  const url = `${origin}/${page.slug}`;
  write(`${page.slug}.html`, document({
    slug: page.slug,
    title: `${page.title} | Adport Docs`,
    heading: page.title,
    description: page.description,
    toc,
    structured: [
      websiteNode,
      { '@type': 'TechArticle', '@id': `${url}#article`, headline: page.title, description: page.description, url, inLanguage: 'en', isPartOf: { '@id': websiteNode['@id'] }, author: publisher, publisher },
      { '@type': 'BreadcrumbList', itemListElement: [['Docs', `${origin}/`], [page.title, url]].map(([name, item], at) => ({ '@type': 'ListItem', position: at + 1, name, item })) },
    ],
    body: `<article class="prose"><h1>${escapeHtml(page.title)}</h1>
${page.html}</article>
<footer class="page-end"><a class="source" href="${repository}/edit/main/${page.source}">Edit this page on GitHub</a>
<nav aria-label="Previous and next page">${step(pages[position - 1], 'prev', 'Previous')}${step(pages[position + 1], 'next', 'Next')}</nav></footer>`,
  }));
}

const card = (slug, name, text) => {
  const page = pages.find(item => item.slug === slug);
  if (!page) throw new Error(`Unknown page: ${slug}`);
  return `<li><a href="/${slug}">${icon(name)}<span><strong>${escapeHtml(page.label)}</strong>${escapeHtml(text)}</span></a></li>`;
};
write('index.html', document({
  slug: '',
  title: 'Adport Docs: connect ad accounts to AI assistants',
  heading: 'Adport Docs',
  description: homeDescription,
  className: 'home',
  structured: [websiteNode],
  body: `<h1>Adport Docs</h1>
<p class="lead">Connect your ad accounts to ChatGPT, Claude or another assistant. Read reports, preview changes and approve them.</p>
<ul class="cards">
${card('quick-start', 'rocket-launch', 'Connect an account and run a first report.')}
${card('connect-an-assistant', 'plugs-connected', 'ChatGPT, Claude, Codex, Cursor and other clients.')}
${card('approving-changes', 'shield-check', 'What is checked before an ad changes.')}
${card('projects-and-roles', 'users-three', 'Separate clients and limit who can change ads.')}
${card('cli', 'terminal-window', 'Every command of the open-source CLI.')}
${card('self-hosting', 'hard-drives', 'Use your own machine and your own credentials.')}
</ul>
<h2 id="platforms">Ad platforms</h2>
${logoGrid(platforms)}
<h2 id="analytics">Analytics and tracking</h2>
${logoGrid(sources)}
<p class="help">Something missing or wrong? <a href="${repository}/issues">Open an issue on GitHub</a> or <a href="${website}/support">contact support</a>.</p>`,
}));
write('404.html', document({
  slug: '404',
  title: 'Page not found | Adport Docs',
  index: false,
  body: `<article class="prose"><h1>Page not found</h1><p>This page does not exist or has moved. Search the docs, or go to the <a href="/">start page</a>.</p></article>`,
}));

// One entry per section, so a search result opens at the right heading.
const search = pages.flatMap(page => {
  const url = `/${page.slug}`;
  return page.html.split(/(?=<h[23] id=")/).map(part => {
    const heading = part.match(/^<h[23] id="([^"]+)">(.*?)<\/h[23]>/s);
    const text = plainText(heading ? part.slice(heading[0].length) : part.replace(/<ul class="logo-grid">.*?<\/ul>/s, ''));
    return { page: page.title, group: page.group, heading: heading ? plainText(heading[2]) : '', url: heading ? `${url}#${heading[1]}` : url, text: heading ? text : `${page.description} ${text}` };
  });
});
write('search.json', JSON.stringify(search));

write('docs.css', css);
write('docs.js', script);
write('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`);
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${['', ...pages.map(page => page.slug)].map(slug => `  <url><loc>${origin}/${slug}</loc></url>`).join('\n')}\n</urlset>\n`);
write('llms.txt', `# Adport Docs\n\n> ${homeDescription}\n\nProduct website: ${website}\nSource code: ${repository}\n\n${navigation.map(group => `## ${group.title}\n\n${group.pages.map(page => `- [${page.label}](${origin}/${page.slug}): ${page.description}`).join('\n')}`).join('\n\n')}\n`);
for (const file of ['favicon.svg', 'og-image.png', 'fonts']) cpSync(path.join(here, file), path.join(site, file), { recursive: true });

// The first docs site used names such as docs--providers--x.html.
const oldName = source => source.replace(/\.md$/, '.html').replaceAll('/', '--');
const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const redirect = (src, location) => ({ src, status: 308, headers: { Location: location } });
const redirects = [
  ...[...new Set(pages.map(page => page.source))].map(source => redirect(`^/${escapeRegex(oldName(source))}$`, `/${(pages.find(page => page.source === source && !page.section) ?? pages.find(page => page.source === source)).slug}`)),
  ...movedToGitHub.map(source => redirect(`^/${escapeRegex(oldName(source))}$`, `${repository}/blob/main/${source}`)),
  redirect('^/index(?:\\.html)?$', '/'),
  redirect('^/(.+)\\.html$', '/$1'),
  redirect('^/(.+)/$', '/$1'),
];
const security = {
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};
writeFileSync(path.join(output, 'config.json'), JSON.stringify({
  version: 3,
  routes: [
    { src: '/.*', headers: security, continue: true },
    { src: '/fonts/.*|/docs\\.(?:css|js)', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
    ...redirects,
    { handle: 'filesystem' },
    { src: '/.*', status: 404, dest: '/404.html' },
  ],
  overrides: Object.fromEntries(pages.map(page => [`${page.slug}.html`, { path: page.slug }])),
}, null, 2));
console.log(`Built ${pages.length} pages for ${origin}`);
