import { phosphor } from './phosphor-icons.mjs';
import { withSupport } from './website-support.mjs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { providers } from './website-providers.mjs';
import { measurementSection } from './website-measurement.mjs';
import { agentSetups, CHATGPT_PLUGIN_URL, cloudSignInUrl, cloudSignupUrl, mcpBaseUrl, cursorInstallUrl } from './website-agent-setups.mjs';
import { claudeGuideForProvider } from './resource-content/claude-connections.mjs';
import { chatgptGuideForProvider } from './resource-content/chatgpt-connections.mjs';
import { workflowClusters } from './website-resources.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const site = path.join(root, 'website');
const check = process.argv.includes('--check');
const home = await readFile(path.join(site, 'index.html'), 'utf8');
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const get = pattern => {
  const result = home.match(pattern)?.[0];
  if (!result) throw new Error(`Landing component not found: ${pattern}`);
  return result;
};
const header = get(/<header class="site-header">[\s\S]*?<\/header>/);
const footer = get(/<footer class="site-footer">[\s\S]*?<\/footer>/);
const signup = `<a class="primary-action" href="${cloudSignupUrl}">Start free</a>`;
const github = get(/<a class="text-action github-link"[\s\S]*?<\/a>/);
const cloudCta = get(/<section class="cloud-cta"[\s\S]*?<\/section>/);
const logo = provider => get(new RegExp(`<svg[^>]*class="${provider.id}-logo"[\\s\\S]*?<\\/svg>`));
const agentLogo = id => {
  // Official Model Context Protocol mark (Simple Icons), same as the Cloud app's SiModelcontextprotocol.
  if (id === 'mcp') return '<svg class="agent-brand-logo agent-brand-mcp" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M13.85 0a4.16 4.16 0 0 0-2.95 1.217L1.456 10.66a.835.835 0 0 0 0 1.18.835.835 0 0 0 1.18 0l9.442-9.442a2.49 2.49 0 0 1 3.541 0 2.49 2.49 0 0 1 0 3.541L8.59 12.97l-.1.1a.835.835 0 0 0 0 1.18.835.835 0 0 0 1.18 0l.1-.098 7.03-7.034a2.49 2.49 0 0 1 3.542 0l.049.05a2.49 2.49 0 0 1 0 3.54l-8.54 8.54a1.96 1.96 0 0 0 0 2.755l1.753 1.753a.835.835 0 0 0 1.18 0 .835.835 0 0 0 0-1.18l-1.753-1.753a.266.266 0 0 1 0-.394l8.54-8.54a4.185 4.185 0 0 0 0-5.9l-.05-.05a4.16 4.16 0 0 0-2.95-1.218c-.2 0-.401.02-.6.048a4.17 4.17 0 0 0-1.17-3.552A4.16 4.16 0 0 0 13.85 0m0 3.333a.84.84 0 0 0-.59.245L6.275 10.56a4.186 4.186 0 0 0 0 5.902 4.186 4.186 0 0 0 5.902 0L19.16 9.48a.835.835 0 0 0 0-1.18.835.835 0 0 0-1.18 0l-6.985 6.984a2.49 2.49 0 0 1-3.54 0 2.49 2.49 0 0 1 0-3.54l6.983-6.985a.835.835 0 0 0 0-1.18.84.84 0 0 0-.59-.245"/></svg>';
  const markup = get(new RegExp(`<span class="agent agent-${id}">[\\s\\S]*?<\\/svg>`));
  return markup.slice(markup.indexOf('<svg')).replace('<svg ', `<svg class="agent-brand-logo agent-brand-${id}" aria-hidden="true" focusable="false" `);
};
const href = provider => `/providers/${provider.slug}`;
const code = text => `<pre><code>${escape(text)}</code></pre>`;
const copy = (text, label) => `<button class="text-action copy-chip" type="button" data-copy-command="${escape(text)}"><span class="copy-label" aria-live="polite">${escape(label)}</span></button>`;
const cmd = (text, label = 'Copy') => `<div class="cmd${text.includes('\n') ? ' cmd-block' : ''}">${text.includes('\n') ? code(text) : `<code>${escape(text)}</code>`}${copy(text, label)}</div>`;
const setupLink = (url, label) => `<a class="text-link" href="${escape(url)}">${escape(label)} ${phosphor('arrow-up-right')}</a>`;
function agentPanel(agent, context, home) {
  const isCursor = agent.id === 'cursor';
  const open = isCursor ? setupLink(cursorInstallUrl(mcpBaseUrl), 'Add to Cursor') : agent.open ? setupLink(agent.open.href, agent.open.label) : '';
  const manual = `<p>${escape(agent.instructions)}${home && open ? ` ${open}` : ''}</p>${!home && open ? `<p>${open}</p>` : ''}${!home && isCursor ? '<p>Add this configuration to ~/.cursor/mcp.json for manual setup.</p>' : ''}${cmd(agent.command(mcpBaseUrl), home ? 'Copy' : `Copy ${agent.name} setup`)}<p class="agent-next">${escape(agent.nextStep)}</p>${agent.id === 'codex' ? cmd('codex mcp login adport', home ? 'Copy' : 'Copy sign-in command') : ''}`;
  const heading = home ? '' : `<h3>Use ${escape(context)} in ${agent.id === 'mcp' ? 'any MCP client' : agent.name}</h3>`;
  const content = agent.id === 'chatgpt'
    ? `<p>${setupLink(CHATGPT_PLUGIN_URL, 'Add Adport to ChatGPT')}</p><p class="agent-next">Sign in to Adport and choose the project to connect. Select Adport in your conversation.</p><details class="agent-manual"><summary>Manual MCP setup</summary>${manual}<p class="agent-note">Your ChatGPT workspace must allow custom MCP plugins. ${setupLink(agent.docsUrl, 'ChatGPT custom MCP documentation')}</p></details>`
    : manual;
  return `<div class="agent-instructions" id="agent-panel-${agent.id}" role="tabpanel" aria-labelledby="agent-tab-${agent.id}" tabindex="0">${heading}${content}</div>`;
}
const setupTabs = (context = 'your ads', { home = false } = {}) => `<div class="agent-setup" data-agent-tabs>${home ? '' : `
  <p class="agent-setup-intro">Adport Cloud is in public early access. <a href="${cloudSignupUrl}">Create a free account</a> to connect your ad accounts.</p>
  <p class="agent-setup-intro">Connect your ad accounts in Adport, then choose your AI assistant below.</p>`}
  <div class="agent-tab-list" role="tablist" aria-label="AI tool setup instructions" hidden>${agentSetups.map((agent, i) => `<button class="agent-tab" type="button" role="tab" id="agent-tab-${agent.id}" aria-controls="agent-panel-${agent.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${agent.logo ? agentLogo(agent.logo) : ''}<span>${agent.name}</span></button>`).join('')}</div>
  ${agentSetups.map(agent => agentPanel(agent, context, home)).join('')}${home ? '' : '\n  <p class="local-option">Use the MCP URL from AI assistants if you run your own Adport deployment. Client settings, workspace permissions, and advertising-platform approvals still apply.</p>'}
</div>`;
// The local server registers the same way in each CLI agent; one tab per agent, with its mark.
const localAgents = [
  { id: 'claude-code', name: 'Claude Code', command: 'claude mcp add --transport stdio adport -- adport mcp' },
  { id: 'codex', name: 'Codex', command: 'codex mcp add adport -- adport mcp' },
  { id: 'cursor', name: 'Cursor', command: '{\n  "mcpServers": {\n    "adport": { "command": "adport", "args": ["mcp"] }\n  }\n}' },
];
const localTabs = () => `<div class="local-tab-list" role="tablist" aria-label="Local agent setup" hidden>${localAgents.map((agent, i) => `<button class="local-tab" type="button" role="tab" id="local-tab-${agent.id}" aria-controls="local-panel-${agent.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${agentLogo(agent.id)}${escape(agent.name)}</button>`).join('')}</div>${localAgents.map(agent => `<div class="local-panel" id="local-panel-${agent.id}" role="tabpanel" aria-labelledby="local-tab-${agent.id}">${cmd(agent.command)}</div>`).join('')}`;
const homeSetup = () => `<!-- agent-setup:start -->
      <section class="setup" id="setup" aria-labelledby="agent-title">
        <div class="section-intro">
          <p class="section-kicker">Get started</p>
          <h2 id="agent-title">Connect the AI you use.</h2>
          <p>Add Adport to the AI you already use. Every write still goes through the same gate.</p>
        </div>
        <div class="setup-layout">
          <div class="setup-card setup-cloud">
            <div class="setup-card-head"><h3>Adport Cloud</h3><span class="setup-badge">Early access</span></div>
            <p class="setup-sub">Hosted MCP with OAuth sign-in. Connect your ad accounts in Adport, then add one URL to your assistant.</p>
            ${setupTabs('your ads', { home: true })}
            <p class="setup-foot"><a class="text-link" href="${cloudSignupUrl}">Create a free account</a> or <a class="text-link" href="${cloudSignInUrl}">sign in</a>.</p>
          </div>
          <aside class="setup-card setup-local" id="local" aria-labelledby="local-title">
            <div class="setup-card-head"><h3 id="local-title">Run it locally</h3><span class="setup-badge setup-badge-go">Open source</span></div>
            <p class="setup-sub">Apache-2.0 and free. Bring your own credentials; Node.js 22.13 or newer.</p>
            <ol class="steps">
              <li><span class="step-title">Install the CLI</span>${cmd('npm install -g adport')}</li>
              <li><span class="step-title">Connect a platform</span>${cmd('adport connect google')}</li>
              <li><span class="step-title">Run a report</span>${cmd('adport report --provider google --range last_7_days')}</li>
              <li data-agent-tabs><span class="step-title">Add it to your agent</span>${localTabs()}</li>
            </ol>
            <p class="setup-foot">${github}</p>
          </aside>
        </div>
      </section>
<!-- agent-setup:end -->`;
const card = p => `<li><a href="${href(p)}">${logo(p)}<span class="pg-text"><span class="pg-name">${escape(p.name)}</span><span class="pg-label">${escape(p.label)}</span></span></a></li>`;

function document({ title, description, pathname, content, name }) {
  const canonical = `https://www.adport.dev${pathname}`;
  const crumbs = [{ '@type': 'ListItem', position: 1, name: 'Adport', item: 'https://www.adport.dev/' }, { '@type': 'ListItem', position: 2, name: 'Ad integrations', item: 'https://www.adport.dev/providers' }];
  if (pathname !== '/providers') crumbs.push({ '@type': 'ListItem', position: 3, name, item: canonical });
  const schema = { '@context': 'https://schema.org', '@graph': [
    { '@type': 'WebPage', '@id': `${canonical}#webpage`, url: canonical, name: title, description, inLanguage: 'en', isPartOf: { '@type': 'WebSite', name: 'Adport', url: 'https://www.adport.dev/' } },
    { '@type': 'BreadcrumbList', itemListElement: crumbs },
  ] };
  return withSupport(`<!doctype html>
<!-- Generated by scripts/website/build-provider-pages.mjs. Edit scripts/website/website-providers.mjs or the shared template. -->
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escape(title)}</title>
  <meta name="description" content="${escape(description)}" />
  <meta name="theme-color" content="#f7f7f5" />
  <link rel="canonical" href="${canonical}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="Adport" />
  <meta property="og:title" content="${escape(title)}" />
  <meta property="og:description" content="${escape(description)}" />
  <meta property="og:url" content="${canonical}" />
  <meta property="og:image" content="https://www.adport.dev/og-image.png?v=8" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="In Adport, your agent proposes. You see the diff. Then it runs." />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escape(title)}" />
  <meta name="twitter:description" content="${escape(description)}" />
  <meta name="twitter:image" content="https://www.adport.dev/og-image.png?v=8" />
  <link rel="icon" href="/favicon.svg?v=2" type="image/svg+xml" />
  <link rel="preload" href="/fonts/overpass-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin />
  <link rel="stylesheet" href="/site.css" />
  <link rel="stylesheet" href="/providers.css" />
  <script type="application/ld+json">${JSON.stringify(schema).replaceAll('<', '\\u003c')}</script>
  <script src="/site.js" defer></script>
</head>
<body class="provider-page">
  <a class="skip-link" href="#main">Skip to content</a>
  ${header}
  ${content}
  ${cloudCta}
  ${footer}
</body>
</html>
`);
}

function providerPage(p) {
  const relatedTopics = workflowClusters.filter(cluster => cluster.providers.includes(p.id));
  const install = 'npm install -g adport';
  const connect = `adport connect ${p.id}`;
  const check = `adport doctor\nadport accounts --provider ${p.id}`;
  return document({ title: `${p.name} MCP for Claude, Cursor & ChatGPT | Adport`, description: p.description, pathname: href(p), name: p.name,
    content: `<main class="provider" id="main">
    <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="/">Adport</a><span aria-hidden="true">/</span><a href="/providers">Integrations</a><span aria-hidden="true">/</span><span aria-current="page">${escape(p.name)}</span></nav>
    <section class="p-hero" aria-labelledby="provider-title">
      <div class="p-hero-copy">
        <p class="p-kicker"><span class="p-logo">${logo(p)}</span>${escape(p.name)} MCP server</p>
        <h1 id="provider-title">${escape(p.headline ?? `${p.name}, from your AI agent.`)}</h1>
        <p class="lede">${escape(p.intro)}</p>
        <div class="hero-actions">${signup}${github}</div>
        <p class="local-option">Prefer to run it on your machine? <a class="text-link" href="#connect">Local setup for ${escape(p.name)}</a></p>
      </div>
      <aside class="console p-prompts" aria-label="Example prompts for ${escape(p.name)}">
        <div class="console-bar"><span class="console-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="console-title">${escape(p.label)}</span></div>
        <ol class="p-prompt-list">${p.prompts.map(text => `<li class="msg msg-user"><span class="who">You</span><p>${escape(text)}</p></li>`).join('')}</ol>
        <p class="p-prompt-note">Example prompts, not live results. Your agent uses the accounts and permissions you connect.</p>
      </aside>
    </section>

    <section class="p-section" aria-labelledby="capabilities-title">
      <div class="section-intro"><h2 id="capabilities-title">What you can do with ${escape(p.name)} MCP</h2></div>
      <div class="p-workflows">${p.workflows.map(([title, text]) => `<article><h3>${escape(title)}</h3><p>${escape(text)}</p></article>`).join('')}</div>
      <aside class="p-nuance" aria-labelledby="nuance-title"><h3 id="nuance-title">Know what the data means</h3><p>${escape(p.nuance)}</p></aside>${relatedTopics.length ? `
      <p class="p-links">${relatedTopics.map(cluster => `<a class="text-link" href="/resources/${escape(cluster.slug)}">${escape(cluster.task)}</a>`).join('')}</p>` : ''}
    </section>${p.cloudSetup ? `

    <section class="p-section" aria-labelledby="cloud-connect-title">
      <div class="section-intro"><h2 id="cloud-connect-title">Connect ${escape(p.name)} in Adport Cloud</h2><p>Start with read-only reporting on the free plan. Paid plans add supported writes with an approval step.</p></div>
      <ol class="steps">${p.cloudSetup.map(step => `<li>${escape(step)}</li>`).join('')}</ol>
      <p class="p-links">${p.guides.map(([link, label]) => `<a class="text-link" href="${escape(link)}">${escape(label)}</a>`).join('')}</p>
    </section>` : ''}

    <section class="p-section" id="connect" aria-labelledby="connect-title">
      <div class="section-intro">
        <h2 id="connect-title">Prefer local setup for ${escape(p.name)}?</h2>
        <p>The npm CLI and MCP server run on your machine. You need Node.js 22.13 or newer, your own provider credentials, and permission to access the ad account.</p>
      </div>
      <div class="p-connect">
        <ol class="steps">
          <li><span class="step-title">Install Adport</span>${cmd(install, 'Copy')}${p.localPrerelease ? `<span class="step-text">Use a build that includes ${escape(p.name)}. If your npm version predates the connector, <a href="https://github.com/ynnickw/adport#development">build Adport from source</a>.</span>` : ''}</li>
          <li><span class="step-title">Connect ${escape(p.name)}</span>${cmd(connect, 'Copy')}<span class="step-text">${escape(p.connection)}</span></li>
          <li><span class="step-title">Check your connection</span>${cmd(check, 'Copy')}<span class="step-text">Check that the intended account appears before asking your agent to report on it. Never paste tokens, client secrets, or private keys into chat.</span></li>
          <li><span class="step-title">Register a local stdio client</span>${cmd('claude mcp add --transport stdio adport -- adport mcp')}<span class="step-text">For Cursor, merge <code>{"mcpServers":{"adport":{"command":"adport","args":["mcp"]}}}</code> into your MCP configuration. ChatGPT uses the HTTP endpoint above instead of launching a local process.</span></li>
        </ol>
        <aside class="p-requirements" aria-labelledby="requirements-title">
          <h3 id="requirements-title">Before you connect</h3>
          <ul>${p.prerequisites.map(text => `<li>${escape(text)}</li>`).join('')}</ul>
          <p class="p-links"><a class="text-link" href="https://github.com/ynnickw/adport/blob/main/${p.guide}">Full ${escape(p.name)} connection guide</a><a class="text-link" href="${p.reference}" rel="noreferrer">Official ${escape(p.name)} API documentation</a></p>
          <p class="p-fineprint">Adport is independent and is not endorsed by ${escape(p.name)}. Provider access and approval are separate from installing this package.</p>
        </aside>
      </div>
    </section>

    <section class="p-section" aria-labelledby="agent-title">
      <div class="section-intro"><h2 id="agent-title">Use ${escape(p.name)} from your agent.</h2></div>
      ${setupTabs(p.name)}
    </section>

    <section class="p-safety" aria-labelledby="safety-title">
      <div><h2 id="safety-title">A suggestion is not a live change.</h2><a class="text-link" href="/#gate">Try the write gate</a></div>
      <div><p>The first mutation call returns a preview and a short-lived pending-operation token. Applying requires that token and the same arguments. Budget caps and protected accounts are checked by the policy engine; new campaigns are paused by policy.</p><p>Local operations are recorded in an append-only audit log. An approved preview is not a guarantee of provider acceptance, and a connected agent does not grant additional account permissions.</p></div>
    </section>

    <section class="p-section p-faq" aria-labelledby="faq-title"><div class="section-intro"><h2 id="faq-title">${escape(p.name)} MCP questions</h2></div>
      <div class="p-faq-list">
        <details open><summary>${escape(p.faq[0])}</summary><p>${escape(p.faq[1])}</p></details>${claudeGuideForProvider[p.id] ? `
        <details><summary>How do I connect ${escape(p.name)} to Claude or Claude Code?</summary><p>Follow the <a href="/resources/${claudeGuideForProvider[p.id]}">${escape(p.name)} and Claude setup guide</a> for account authorization, MCP commands, a first report, and platform-specific reporting details. Choose the hosted connection offered in your workspace or the local setup with your own provider credentials.</p></details>` : ''}${chatgptGuideForProvider[p.id] ? `
        <details><summary>How do I connect ${escape(p.name)} to ChatGPT?</summary><p>Follow the <a href="/resources/${chatgptGuideForProvider[p.id]}">${escape(p.name)} and ChatGPT guide</a> for the hosted MCP plugin, OAuth project authorization, reporting prompts, and provider-specific troubleshooting. Start with a verified account read before requesting changes.</p></details>` : ''}
        <details><summary>Can I use ${escape(p.name)} locally without Adport Cloud?</summary><p>Yes. ${p.localPrerelease ? 'Use an Adport build that includes this connector' : 'Install Adport from npm'}, connect your own ${escape(p.name)} credentials, and register the local MCP server with a stdio-compatible agent such as Claude Code or Cursor. Your provider may have its own approval, access, or billing requirements.</p></details>
        <details><summary>Why can I connect an account but not read a report or apply a change?</summary><p>Account discovery, reporting, and mutations can require different permissions. Check the requested account, provider app scopes, advertiser eligibility, and environment. Start with <code>adport doctor</code> and the connection guide above. Do not bypass a denied operation by sharing secrets with the agent.</p></details>
      </div>
    </section>

    <section class="p-section" aria-labelledby="related-title">
      <div class="p-related-head"><h2 id="related-title">Connect the rest of your ad stack.</h2><a class="text-link" href="/providers">All integrations</a></div>
      <ul class="platform-grid p-directory">${p.related.map(id => card(providers.find(item => item.id === id))).join('')}</ul>
    </section>
    </main>`,
  });
}

const output = new Map(providers.map(p => [`providers/${p.slug}.html`, providerPage(p)]));
output.set('providers.html', document({ title: 'Ads, analytics and tracking integrations | Adport', description: 'Connect ad accounts, website and product analytics, Search Console and Google Tag Manager to your AI assistant with Adport MCP.', pathname: '/providers', name: 'Integrations', content: `<main class="provider" id="main">
    <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="/">Adport</a><span aria-hidden="true">/</span><span aria-current="page">Integrations</span></nav>
    <section class="p-directory-hero" aria-labelledby="directory-title">
      <h1 id="directory-title">Connect your ads and analytics</h1>
      <p class="lede">Find setup instructions, supported changes, and reporting details for ${providers.length} advertising integrations. Start free with Adport Cloud or use your own provider credentials with the open-source CLI. Connection requirements vary by platform.</p>
    </section>
    <section aria-label="Advertising integrations"><ul class="platform-grid p-directory p-directory-all">${providers.map(card).join('')}<li class="platform-request"><a href="https://github.com/ynnickw/adport/issues" rel="noreferrer"><span class="request-plus" aria-hidden="true"></span><span class="pg-text"><span class="pg-name">Request a platform</span><span class="pg-label">Tell us which ad platform your agent should reach next.</span></span></a></li></ul></section>
    ${measurementSection()}
    <section class="p-section p-boundary" aria-labelledby="boundary-title">
      <div class="section-intro"><h2 id="boundary-title">One protocol. Platform-specific details.</h2></div>
      <div><p>Each provider has its own account permissions, reporting definitions, API approval process, and supported operations. These guides explain what the connector can do and what you need before connecting. Adport uses the Model Context Protocol (MCP) to expose the same guarded tools to compatible agents.</p><p>Local integrations are included in the npm package. HTTP MCP clients use the same workspace-scoped OAuth connection. No connection method bypasses platform approval.</p><p>Looking for a specific assistant? Follow the <a href="/resources/connect-ads-to-claude">Claude setup guides</a> or <a href="/resources/connect-ads-to-chatgpt">ChatGPT setup guides</a> for your advertising platform.</p></div>
    </section>
  </main>` }));

// Keep existing sitemap entries and add the discoverable provider hierarchy once.
let sitemap = await readFile(path.join(site, 'sitemap.xml'), 'utf8');
sitemap = sitemap.replace(/\s*<url><loc>https:\/\/www\.adport\.dev\/providers(?:\/[^<]+)?<\/loc><\/url>/g, '');
sitemap = sitemap.replace('</urlset>', `  <url><loc>https://www.adport.dev/providers</loc></url>\n${providers.map(p => `  <url><loc>https://www.adport.dev${href(p)}</loc></url>`).join('\n')}\n</urlset>`);
output.set('sitemap.xml', sitemap);

const measurementMarker = /<!-- measurement:start -->[\s\S]*?<!-- measurement:end -->/;
if (!measurementMarker.test(home)) throw new Error('Homepage measurement markers missing.');
let linkedHome = home.replace(/<!-- agent-setup:start -->[\s\S]*?<!-- agent-setup:end -->/, homeSetup())
  .replace(measurementMarker, `<!-- measurement:start -->\n      ${measurementSection()}\n      <!-- measurement:end -->`);
for (const p of providers) {
  const svg = logo(p);
  const start = linkedHome.indexOf(svg);
  const liStart = linkedHome.lastIndexOf('<li>', start);
  const liEnd = linkedHome.indexOf('</li>', start);
  const item = linkedHome.slice(liStart, liEnd + 5);
  if (!item.includes('<a ')) linkedHome = linkedHome.replace(item, `<li><a href="${href(p)}">${item.slice(4, -5)}</a></li>`);
}
output.set('index.html', linkedHome);

let stale = false;
for (const [file, content] of output) {
  const target = path.join(site, file);
  const current = await readFile(target, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (current === content) continue;
  if (check) { console.error(`Out of date: website/${file}`); stale = true; continue; }
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}
if (stale) process.exitCode = 1;
else console.log(`${check ? 'Verified' : 'Generated'} ${providers.length} provider pages, directory, homepage links, and sitemap.`);
