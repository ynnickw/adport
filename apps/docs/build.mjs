// Builds the documentation site as Vercel Build Output (https://vercel.com/docs/build-output-api).
// DOCS_ORIGIN sets the address used in canonical links and the sitemap.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PROVIDER_LOGOS } from '../../packages/mcp/src/ui/provider-logos.ts';
import { icon } from './icons.mjs';
import { copyButton, escapeHtml, linkCard, linkResolver, plainMarkdown, plainText, promptBlock, readTokens, render } from './markdown.mjs';
import { areas, movedToGitHub, navigation } from './navigation.mjs';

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
  'packages/gtm/README.md': '/platforms/google-tag-manager',
};

const read = file => readFileSync(path.join(root, file), 'utf8');
const pages = navigation.flatMap(group => group.pages.map(page => ({ ...page, group })));
for (const page of pages) {
  page.markdown = read(page.source);
  Object.assign(page, readTokens(page.markdown));
  if (!page.title) throw new Error(`${page.source} has no title`);
}
for (const page of pages) {
  const resolve = linkResolver({ source: page.source, pages, aliases, repository });
  // The first paragraph is the summary under the title.
  const [first, ...rest] = page.tokens.filter(token => token.type !== 'space');
  if (first?.type !== 'paragraph') throw new Error(`${page.source} must start with a one-paragraph summary`);
  Object.assign(page, render(rest, resolve), { lead: render([first], resolve).html.replace('<p>', '<p class="lead">'), markdown: plainMarkdown(page.markdown, resolve, origin) });
}

const logoTiles = {
  google: '#fff', meta: '#fff', microsoft: '#fff', tiktok: '#fff', apple: '#fff', ebay: '#fff', ga4: '#fff', gsc: '#fff', matomo: '#fff', posthog: '#fff', gtm: '#fff',
  reddit: '#ff4500', snapchat: '#fffc00', pinterest: '#e60023', spotify: '#1ed760', linkedin: '#0a66c2', openai: '#111', x: '#111', gravity: '#111',
};
// The logos carry inline styles, which the content security policy blocks. Their color attributes do the same job.
const logo = name => `<span class="logo logo-${name}">${PROVIDER_LOGOS[name].replace(/ style="[^"]*"/g, '')}</span>`;
const [adPlatforms, analytics] = areas.find(area => area.title === 'Platforms').groups.filter(group => group.platforms).map(group => group.platforms);
// docs/providers.md used to hold these platforms as sections. Their anchors still work as ids in the grid.
const oldAnchors = { 'google-ads': 'google-ads', 'meta-ads': 'meta-ads', 'tiktok-ads': 'tiktok-ads', 'apple-ads': 'apple-ads', 'microsoft-ads': 'microsoft-advertising', 'reddit-ads': 'reddit-ads' };
const logoGrid = (groups, anchors) => `<ul class="logo-grid">${groups.map(({ title, logo: name, pages: [{ slug }] }) => {
  const anchor = anchors && oldAnchors[slug.split('/').at(-1)];
  return `<li${anchor ? ` id="${anchor}"` : ''}><a href="/${slug}">${logo(name)}${escapeHtml(title)}</a></li>`;
}).join('')}</ul>`;

const overview = pages.find(page => page.slug === 'platforms');
overview.html = `<h2 id="ad-platforms">Ad platforms</h2>\n${logoGrid(adPlatforms, true)}\n<h2 id="analytics-and-tracking">Analytics and tracking</h2>\n${logoGrid(analytics)}\n${overview.html}`;
overview.headings.unshift({ id: 'ad-platforms', depth: 2, text: 'Ad platforms' }, { id: 'analytics-and-tracking', depth: 2, text: 'Analytics and tracking' });

// A platform overview ends with cards for its guides.
for (const { title, pages: [first, ...guides] } of [...adPlatforms, ...analytics]) {
  if (!guides.length) continue;
  const page = pages.find(item => item.slug === first.slug);
  page.html += `<h2 id="guides"><a class="anchor" href="#guides">${escapeHtml(title)} guides</a></h2>\n<ul class="cards">${guides.map(({ slug, label, description }) => linkCard({ href: `/${slug}`, label, text: description })).join('')}</ul>\n`;
  page.headings.push({ id: 'guides', depth: 2, text: `${title} guides` });
}

const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 10);
const css = readFileSync(path.join(here, 'assets/docs.css'), 'utf8')
  + Object.entries(logoTiles).map(([name, color]) => `.logo-${name}{background:${color}}`).join('') + '\n';
const script = readFileSync(path.join(here, 'assets/docs.js'), 'utf8');

const pageLink = (page, current, label = page.label) => `<a href="/${page.slug}"${page.slug === current ? ' aria-current="page"' : ''}>${label}</a>`;
const platformItem = ({ title, logo: name, pages: [first, ...guides] }, current) => {
  const open = [first, ...guides].some(page => page.slug === current);
  const list = open && guides.length ? `<ul>${[first, ...guides].map(page => `<li>${pageLink(page, current, escapeHtml(page.label))}</li>`).join('')}</ul>` : '';
  const label = `${logo(name)}${escapeHtml(title)}`;
  return `<li class="platform${open ? ' open' : ''}">${list ? `<a href="/${first.slug}">${label}</a>` : pageLink(first, current, label)}${list}</li>`;
};
const sidebar = (area, current) => area.groups.map(group => `<section><h2>${escapeHtml(group.title)}</h2><ul>${group.platforms
  ? group.platforms.map(platform => platformItem(platform, current)).join('')
  : group.pages.map(page => `<li>${pageLink(page, current, escapeHtml(page.label))}</li>`).join('')}</ul></section>`).join('\n');
const areaStart = area => `/${area.groups[0].pages[0].slug}`;
const areaTabs = current => areas.map(area => `<a href="${areaStart(area)}"${area === current ? ' aria-current="true"' : ''}>${escapeHtml(area.title)}</a>`).join('\n');

function document({ slug, title, heading = title, description, body, toc = '', structured, index = true, className = '', area, page = false }) {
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
<meta name="theme-color" content="#ffffff">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/overpass-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/docs.css?v=${hash(css)}">
<noscript><link rel="stylesheet" href="/noscript.css"></noscript>${page ? `
<link rel="alternate" type="text/markdown" href="/${slug}.md">` : ''}
<script src="/docs.js?v=${hash(script)}" defer></script>
</head>
<body${className ? ` class="${className}"` : ''}>
<a class="skip" href="#content">Skip to content</a>
<header class="top">
<div class="bar">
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
</div>
<nav class="areas" aria-label="Documentation areas">
${areaTabs(area)}
</nav>
</header>
<div class="layout">
<nav id="sidebar" class="sidebar" aria-label="${area ? escapeHtml(area.title) : 'Documentation'}">
${area ? sidebar(area, slug) : areas.map(item => `<section><h2>${escapeHtml(item.title)}</h2><ul>${item.groups.flatMap(group => group.platforms ? [] : group.pages).map(entry => `<li>${pageLink(entry, slug, escapeHtml(entry.label))}</li>`).join('')}</ul></section>`).join('\n')}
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
  const area = areas.find(item => item.title === page.group.area);
  const contents = page.headings.filter(heading => heading.depth === 2 || heading.depth === 3);
  const listed = contents.length > 16 ? contents.filter(heading => heading.depth === 2) : contents;
  const url = `${origin}/${page.slug}`;
  const toc = `<aside class="toc">${listed.length > 1 ? `<nav aria-labelledby="toc-title"><h2 id="toc-title">On this page</h2><ul>${listed.map(heading => `<li class="depth-${heading.depth}"><a href="#${heading.id}">${escapeHtml(heading.text)}</a></li>`).join('')}</ul></nav>` : ''}
<ul class="page-links"><li><a href="${repository}/edit/main/${page.source}">${icon('pencil-simple')}Edit this page</a></li><li><a href="${repository}/issues">${icon('chat-circle-text')}Report a problem</a></li></ul></aside>`;
  const sibling = other => other && other.group.area === page.group.area ? other : undefined;
  const name = other => other.label === 'Overview' ? other.group.title : other.label;
  const step = (other, rel, label) => other ? `<a rel="${rel}" class="${rel}" href="/${other.slug}"><small>${label}</small><span>${rel === 'prev' ? icon('arrow-left') : ''}${escapeHtml(name(other))}${rel === 'next' ? icon('arrow-right') : ''}</span></a>` : '';
  const parent = page.group.logo && page.group.pages[0].slug !== page.slug ? [page.group.title, `/${page.group.pages[0].slug}`] : undefined;
  const trail = [[area.title, areaStart(area)], ...(parent ? [parent] : [])].filter(([, href]) => href !== `/${page.slug}`);
  write(`${page.slug}.md`, page.markdown);
  write(`${page.slug}.html`, document({
    slug: page.slug,
    title: `${page.title} | Adport Docs`,
    heading: page.title,
    description: page.description,
    toc,
    area,
    page: true,
    structured: [
      websiteNode,
      { '@type': 'TechArticle', '@id': `${url}#article`, headline: page.title, description: page.description, url, inLanguage: 'en', isPartOf: { '@id': websiteNode['@id'] }, author: publisher, publisher },
      { '@type': 'BreadcrumbList', itemListElement: [['Docs', '/'], ...trail, [page.title, `/${page.slug}`]].map(([label, href], at) => ({ '@type': 'ListItem', position: at + 1, name: label, item: origin + href })) },
    ],
    body: `<article class="prose">
<header class="page-head">${trail.length ? `<nav class="trail" aria-label="Breadcrumb">${trail.map(([label, href]) => `<a href="${href}">${escapeHtml(label)}</a>`).join(icon('caret-right'))}</nav>` : ''}
<h1>${page.group.logo && !parent ? logo(page.group.logo) : ''}${escapeHtml(page.title)}</h1>
${page.lead}<div class="page-actions"><button type="button" class="copy-page" data-source="/${page.slug}.md" hidden>${icon('copy')}<span>Copy page</span></button><a href="/${page.slug}.md">${icon('markdown-logo')}View as Markdown</a></div></header>
${page.html}</article>
<footer class="page-end"><nav aria-label="Previous and next page">${step(sibling(pages[position - 1]), 'prev', 'Previous')}${step(sibling(pages[position + 1]), 'next', 'Next')}</nav></footer>`,
  }));
}

const card = (slug, symbol, text) => {
  const page = pages.find(item => item.slug === slug);
  if (!page) throw new Error(`Unknown page: ${slug}`);
  return linkCard({ href: `/${slug}`, label: page.label, text, symbol: icon(symbol) });
};
const endpoint = 'https://app.adport.dev/mcp';
write('index.html', document({
  slug: '',
  title: 'Adport Docs: connect ad accounts to AI assistants',
  heading: 'Adport Docs',
  description: homeDescription,
  className: 'home',
  structured: [websiteNode],
  body: `<section class="hero">
<div>
<h1>Adport documentation</h1>
<p class="lead">Connect your ad accounts to ChatGPT, Claude or another assistant. Read reports, preview changes and approve them.</p>
<p class="actions"><a class="button" href="/quick-start">Get started</a><a class="button plain" href="/platforms">Browse platforms</a></p>
</div>
<div class="hero-panel">
<div class="code"><div class="code-head"><span>MCP server address</span>${copyButton('address')}</div><pre tabindex="0"><code>${endpoint}
</code></pre></div>
${promptBlock('Show spend, clicks and conversions by campaign for the last 7 days.')}${promptBlock('Preview a 10% lower daily budget for this campaign. Do not apply it yet.')}</div>
</section>
<h2 id="start">Start here</h2>
<ul class="cards three">
${card('quick-start', 'rocket-launch', 'Connect an account and run a first report.')}
${card('connect-an-assistant', 'plugs-connected', 'Set up ChatGPT, Claude, Codex, Cursor or another client.')}
${card('concepts', 'book-open', 'Learn what projects, profiles, previews and limits mean.')}
</ul>
<h2 id="use">Use Adport</h2>
<ul class="cards three">
${card('approving-changes', 'shield-check', 'See what is checked before an ad changes, and set limits.')}
${card('weekly-briefing', 'calendar-check', 'Compare two weeks and review what needs attention.')}
${card('projects-and-roles', 'users-three', 'Separate clients and decide who can change ads.')}
${card('creative-media', 'images', 'Keep images and videos ready for every platform.')}
${card('reporting-semantics', 'chart-bar', 'Compare currencies, dates and conversions correctly.')}
${card('troubleshooting', 'lifebuoy', 'Fix missing accounts, tools and failed connections.')}
</ul>
<h2 id="platforms">Ad platforms</h2>
${logoGrid(adPlatforms)}
<h2 id="analytics">Analytics and tracking</h2>
${logoGrid(analytics)}
<h2 id="build">Build and self-host</h2>
<ul class="cards three">
${card('cli', 'terminal-window', 'Every command and option of the open-source CLI.')}
${card('self-hosting', 'hard-drives', 'Use your own machine and your own credentials.')}
${card('contributing', 'git-pull-request', 'Set up the repository and add a platform.')}
</ul>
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
  return `${page.lead}${page.html}`.split(/(?=<h[23] id=")/).map(part => {
    const heading = part.match(/^<h[23] id="([^"]+)">(.*?)<\/h[23]>/s);
    const text = plainText(heading ? part.slice(heading[0].length) : part.replace(/<ul class="(?:logo-grid|cards)">.*?<\/ul>/gs, ''));
    return { page: page.title, group: page.group.title, heading: heading ? plainText(heading[2]) : '', url: heading ? `${url}#${heading[1]}` : url, text };
  });
});
write('search.json', JSON.stringify(search));

write('docs.css', css);
write('docs.js', script);
// Without scripts there are no tabs to click, so every tab is shown under its own heading.
write('noscript.css', '.tabs [role=tablist]{display:none}.tabs [role=tabpanel]{display:block;content-visibility:visible}.tabs .tab-title{position:static;width:auto;height:auto;clip-path:none}\n');
write('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`);
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${['', ...pages.map(page => page.slug)].map(slug => `  <url><loc>${origin}/${slug}</loc></url>`).join('\n')}\n</urlset>\n`);
write('llms.txt', `# Adport Docs\n\n> ${homeDescription}\n\nProduct website: ${website}\nSource code: ${repository}\n\n${navigation.map(group => `## ${group.title}\n\n${group.pages.map(page => `- [${page.label === 'Overview' ? group.title : page.label}](${origin}/${page.slug}.md): ${page.description}`).join('\n')}`).join('\n\n')}\n`);
for (const file of ['favicon.svg', 'og-image.png', 'fonts']) cpSync(path.join(here, file), path.join(site, file), { recursive: true });

// The first docs site used names such as docs--providers--x.html.
const oldName = source => source.replace(/\.md$/, '.html').replaceAll('/', '--');
const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const redirect = (src, location) => ({ src, status: 308, headers: { Location: location } });
const redirects = [
  ...pages.map(page => redirect(`^/${escapeRegex(oldName(page.source))}$`, `/${page.slug}`)),
  redirect('^/packages--gtm--README\\.html$', '/platforms/google-tag-manager'),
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
    { src: '/.*\\.md', headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'X-Robots-Tag': 'noindex' }, continue: true },
    { handle: 'filesystem' },
    { src: '/.*', status: 404, dest: '/404.html' },
  ],
  overrides: Object.fromEntries(pages.map(page => [`${page.slug}.html`, { path: page.slug }])),
}, null, 2));
console.log(`Built ${pages.length} pages for ${origin}`);
