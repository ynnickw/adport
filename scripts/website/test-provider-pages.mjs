import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { providers } from './website-providers.mjs';
import { AGENT_SETUPS } from '../../apps/cloud/lib/agent-setups.mjs';
import { agentSetups, CHATGPT_PLUGIN_URL, cloudSignupUrl, mcpBaseUrl } from './website-agent-setups.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const site = path.join(root, 'website');
const home = await readFile(path.join(site, 'index.html'), 'utf8');
const sitemap = await readFile(path.join(site, 'sitemap.xml'), 'utf8');
const pages = await Promise.all(['providers.html', ...providers.map(p => `providers/${p.slug}.html`)].map(async file => [file, await readFile(path.join(site, file), 'utf8')]));

test('Microsoft uses the official four-color symbol on every surface', () => {
  // Microsoft Learn: media/howto-add-branding-in-apps/ms-symbollockup_mssymbol_19.svg
  for (const [file, html] of [['index.html', home], ...pages]) {
    const logo = html.match(/<svg class="microsoft-logo"[\s\S]*?<\/svg>/)?.[0];
    if (!logo) { assert.notEqual(file, 'providers/microsoft-ads.html'); continue; }
    assert(logo.includes('viewBox="0 0 21 21"'), file);
    assert.deepEqual([...logo.matchAll(/fill="(#[a-f0-9]+)"/g)].map(match => match[1]), ['#f25022', '#00a4ef', '#7fba00', '#ffb900'], file);
  }
});

test('Snapchat preserves the official white and black Ghost on a yellow badge everywhere', async () => {
  const source = await readFile(path.join(root, 'apps/cloud/components/snapchat-logo.tsx'), 'utf8');
  const expectedPaths = [...source.matchAll(/<path fill="([^"]+)" d="([^"]+)"/g)].map(match => [match[1], match[2]]);
  assert.equal(expectedPaths.length, 2);
  let count = 0;
  for (const [file, html] of [['index.html', home], ...pages]) {
    for (const [logo] of html.matchAll(/<svg class="snapchat-logo"[\s\S]*?<\/svg>/g)) {
      count++;
      assert(logo.includes('fill="#fffc00"'), `${file}: yellow background missing`);
      assert.deepEqual([...logo.matchAll(/<path fill="([^"]+)" d="([^"]+)"/g)].map(match => [match[1], match[2]]), expectedPaths, file);
    }
    assert(!/<svg stroke="currentColor"[^>]*class="snapchat-logo"/.test(html), `${file}: obsolete silhouette`);
  }
  assert(count >= 3, 'homepage, directory, and Snapchat page must include the badge');
});

test('all provider setup tabs reuse the homepage agent logos', () => {
  for (const [file, html] of pages.filter(([file]) => file.startsWith('providers/'))) {
    for (const id of ['claude', 'cursor', 'chatgpt']) {
      const source = home.match(new RegExp(`<span class="agent agent-${id}">[\\s\\S]*?<\\/svg>`))[0];
      const logo = html.match(new RegExp(`<svg class="agent-brand-logo agent-brand-${id}"[\\s\\S]*?<\\/svg>`))?.[0];
      assert(logo, `${file}: missing ${id} logo`);
      assert(logo.includes('aria-hidden="true"'), `${file}: decorative logo must not repeat the heading`);
      assert.equal(logo.match(/<path[\s\S]*?<\/svg>/)[0], source.match(/<path[\s\S]*?<\/svg>/)[0], `${file}: ${id} logo differs from the homepage`);
    }
  }
});

test('provider instruction tabs have matching labels and panels with no-JavaScript content', () => {
  for (const [file, html] of [['index.html', home], ...pages.filter(([file]) => file.startsWith('providers/'))]) {
    assert.equal([...html.matchAll(/class="agent-tab" type="button" role="tab"/g)].length, 6, file);
    assert.equal([...html.matchAll(/class="agent-instructions"[^>]*role="tabpanel"/g)].length, 6, file);
    const mcpTab = html.match(/<button[^>]*id="agent-tab-mcp"[\s\S]*?<\/button>/)?.[0];
    assert(mcpTab?.includes('class="agent-brand-logo agent-brand-mcp"'), `${file}: MCP logo missing`);
    assert(mcpTab.includes('<path d="M13.85 0a4.16 4.16'), `${file}: not the official MCP mark`);
    assert(mcpTab.includes('Any MCP client'), file);
    for (const { id } of agentSetups) {
      assert(html.includes(`id="agent-tab-${id}" aria-controls="agent-panel-${id}"`), file);
      assert(html.includes(`id="agent-panel-${id}" role="tabpanel" aria-labelledby="agent-tab-${id}" tabindex="0">`), file);
    }
  }
});

test('local setup offers Claude Code, Codex and Cursor, each with its mark and command', () => {
  assert(home.includes('href="#local">Try the open-source CLI</a>'));
  assert(home.includes('id="local" aria-labelledby="local-title"'));
  const connect = home.indexOf('data-copy-command="adport connect google"');
  const report = home.indexOf('data-copy-command="adport report --provider google --range last_7_days"');
  assert(connect >= 0 && report > connect, 'Local reporting should follow provider connection.');
  assert.doesNotMatch(home, /adport --demo/);
  for (const [id, command] of [['claude-code', 'claude mcp add --transport stdio adport -- adport mcp'], ['codex', 'codex mcp add adport -- adport mcp'], ['cursor', '&quot;command&quot;: &quot;adport&quot;']]) {
    const tab = home.match(new RegExp(`<button class="local-tab"[^>]*id="local-tab-${id}"[\\s\\S]*?</button>`))?.[0];
    assert(tab?.includes(`agent-brand-${id}`), `local ${id} tab is missing its mark`);
    const panel = home.match(new RegExp(`<div class="local-panel" id="local-panel-${id}"[\\s\\S]*?</div></div>`))?.[0];
    assert(panel?.includes(command), `local ${id} panel is missing its command`);
  }
});

test('all six public setup guides match the Cloud app instructions and commands', async () => {
  const source = await readFile(path.join(root, 'apps/cloud/app/dashboard/agents/agent-setup-guide.tsx'), 'utf8');
  assert(source.includes("from '@/lib/agent-setups.mjs'"), 'Cloud must use the canonical client setups');
  const cloudSetups = AGENT_SETUPS;
  assert.equal(agentSetups.length, cloudSetups.length);
  for (const setup of agentSetups) {
    const cloud = cloudSetups.find(item => item.id === setup.id);
    assert(cloud, setup.id);
    for (const key of ['name', 'instructions', 'nextStep']) assert.equal(setup[key], cloud[key], `${setup.id}: ${key} drift`);
    assert.equal(setup.command(mcpBaseUrl), cloud.command(mcpBaseUrl), `${setup.id}: command drift`);
  }
});

test('homepage and provider pages link directly to public Cloud signup', () => {
  for (const [file, html] of [['index.html', home], ...pages]) {
    assert(html.includes(`class="header-cta" href="${cloudSignupUrl}">Start free</a>`), file);
    assert(html.includes(`class="primary-action" href="${cloudSignupUrl}">Start free</a>`), file);
  }
  assert(home.includes('id="waitlist" aria-labelledby="cloud-cta-title"'), 'existing waitlist links should reach the Cloud signup section');
});

test('the homepage and provider pages prioritize the published ChatGPT plugin', () => {
  for (const [file, html] of [['index.html', home], ...pages.filter(([file]) => file.startsWith('providers/'))]) {
    const panel = html.match(/id="agent-panel-chatgpt"[\s\S]*?(?=id="agent-panel-codex")/)?.[0];
    assert(panel, file);
    const [primary, manual] = panel.split('<details class="agent-manual">');
    assert(primary.includes(`href="${CHATGPT_PLUGIN_URL}">Add Adport to ChatGPT`), file);
    assert(manual?.includes('choose OAuth'), file);
    assert(manual.includes(`${mcpBaseUrl}/mcp`), file);
  }
});

test('tabs switch by click and keyboard, wrap, and keep exactly one active panel', async () => {
  const tabs = ['claude', 'cursor', 'chatgpt'].map(id => ({
    handlers: {}, attributes: { 'aria-controls': `agent-panel-${id}` }, tabIndex: -1,
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name]; },
    addEventListener(name, handler) { this.handlers[name] = handler; },
    focus() { focused = this; },
  }));
  let focused;
  const panels = tabs.map(tab => ({ id: tab.getAttribute('aria-controls'), hidden: false }));
  const tabList = { hidden: true, querySelectorAll: () => tabs };
  const setup = { querySelector: () => tabList, querySelectorAll: () => panels };
  const document = { querySelector: () => null, querySelectorAll: selector => selector === '[data-agent-tabs]' ? [setup] : [] };
  runInNewContext(await readFile(path.join(site, 'site.js'), 'utf8'), { document });
  const expectSelected = index => {
    assert.equal(tabList.hidden, false);
    tabs.forEach((tab, i) => { assert.equal(tab.attributes['aria-selected'], String(i === index)); assert.equal(tab.tabIndex, i === index ? 0 : -1); });
    panels.forEach((panel, i) => assert.equal(panel.hidden, i !== index));
  };
  const key = (from, key, to) => {
    let prevented = false;
    tabs[from].handlers.keydown({ key, preventDefault() { prevented = true; } });
    assert(prevented); expectSelected(to); assert.equal(focused, tabs[to]);
  };
  expectSelected(0);
  tabs[1].handlers.click(); expectSelected(1);
  key(1, 'ArrowRight', 2); key(2, 'ArrowRight', 0); key(0, 'ArrowLeft', 2);
  key(2, 'Home', 0); key(0, 'End', 2);
});

test('covers all supported advertising providers exactly once', () => {
  assert.deepEqual(providers.map(p => p.id).sort(), ['apple', 'ebay', 'google', 'gravity', 'linkedin', 'meta', 'microsoft', 'openai', 'pinterest', 'reddit', 'snapchat', 'spotify', 'tiktok', 'x']);
  assert.equal(new Set(providers.map(p => p.slug)).size, providers.length);
});

test('the homepage and integrations directory show each measurement provider with its own logo and purpose', async () => {
  const expected = [
    ['/resources/google-analytics-mcp', 'ga4.png', 'Website acquisition'],
    ['/resources/matomo-analytics', 'matomo.png', 'Website traffic and goals'],
    ['/resources/posthog-analytics-mcp', 'posthog.svg', 'Product signups, trials'],
    ['/resources/google-search-console-mcp', 'gsc.png', 'Organic Google Search'],
    ['https://github.com/ynnickw/adport/tree/main/packages/gtm', 'gtm.svg', 'tags, triggers and variables'],
  ];
  const directory = pages.find(([file]) => file === 'providers.html')[1];
  assert(home.includes('href="#analytics-integrations"'));
  for (const html of [home, directory]) {
    const section = html.match(/<section class="measurement-integrations"[^>]*>[\s\S]*?<\/section>/)?.[0];
    assert(section);
    const links = [...section.matchAll(/<a href="([^"]+)">([\s\S]*?)<\/a>/g)];
    assert.equal(links.length, expected.length);
    for (const [href, icon, purpose] of expected) {
      const card = links.find(([, link]) => link === href)?.[2];
      assert(card?.includes(`src="/media/brands/${icon}"`), href);
      assert(card.includes(purpose), href);
      await access(path.join(site, 'media', 'brands', icon));
    }
  }
});

test('titles, descriptions, editorial introductions, and workflow text are distinct', () => {
  for (const pattern of [/<title>(.*?)<\/title>/, /<meta name="description" content="(.*?)"/]) {
    assert.equal(new Set(pages.map(([, html]) => html.match(pattern)?.[1])).size, pages.length);
  }
  assert.equal(new Set(providers.map(p => p.intro)).size, providers.length);
  assert.equal(new Set(providers.flatMap(p => p.workflows.map(([, text]) => text))).size, providers.length * 3);
});

for (const p of providers) {
  test(`${p.name}: searchable, independently useful, linked, and honest about access`, async () => {
    const html = pages.find(([file]) => file === `providers/${p.slug}.html`)[1];
    const url = `https://www.adport.dev/providers/${p.slug}`;
    assert.equal((html.match(/<h1\b/g) || []).length, 1);
    assert(html.includes(`<link rel="canonical" href="${url}"`));
    assert(html.includes(`<meta property="og:url" content="${url}"`));
    assert(html.includes('name="twitter:card" content="summary_large_image"'));
    assert(!/noindex/.test(html));
    assert.equal((sitemap.match(new RegExp(`<loc>${url}</loc>`, 'g')) || []).length, 1);
    assert(home.includes(`href="/providers/${p.slug}"`));
    assert(html.includes(`adport connect ${p.id}`));
    assert(html.includes(`adport accounts --provider ${p.id}`));
    assert(html.includes('claude mcp add --transport stdio adport -- adport mcp'));
    assert(html.includes('Cloud is in public early access'));
    assert(html.includes('Connect your ad accounts in Adport, then choose your AI assistant below.'));
    assert(html.includes('Provider access and approval are separate'));
    assert(html.includes('pending-operation token'));
    assert(html.includes('aria-live="polite"'));
    assert(html.includes(`href="${cloudSignupUrl}">Create a free account</a>`));
    assert.equal(p.workflows.length, 3);
    assert.equal(p.prompts.length, 3);
    assert.equal(p.prerequisites.length, 3);
    const words = html.replace(/<svg[\s\S]*?<\/svg>|<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean);
    assert(words.length > 650, 'page should contain standalone guidance, not just a signup pitch');
    await access(path.join(root, 'packages', p.id, 'src', 'tools.ts'));
    await access(path.join(root, p.guide.split('#')[0]));
  });
}

test('all local links, fragments and assets resolve; forms have unique accessible identifiers', async () => {
  for (const [file, html] of pages) {
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length, `duplicate id in ${file}`);
    for (const [, refs] of html.matchAll(/(?:aria-controls|aria-describedby|for)="([^"]+)"/g)) {
      for (const id of refs.split(' ')) assert(ids.includes(id), `${file}: missing accessible target ${id}`);
    }
    for (const [, target] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (/^(https?:|mailto:)/.test(target)) continue;
      if (target.startsWith('cursor:')) {
        const link = new URL(target.replaceAll('&amp;', '&'));
        assert.equal(link.hostname, 'anysphere.cursor-deeplink');
        assert.equal(link.pathname, '/mcp/install');
        assert.equal(link.searchParams.get('name'), 'adport');
        assert.deepEqual(JSON.parse(Buffer.from(link.searchParams.get('config'), 'base64').toString()), { url: `${mcpBaseUrl}/mcp` });
        continue;
      }
      if (target.startsWith('#')) { assert(ids.includes(target.slice(1)), `${file}: missing fragment ${target}`); continue; }
      assert(target.startsWith('/'), `${file}: nested page needs root-relative assets: ${target}`);
      const pathname = target.split(/[?#]/)[0];
      const destination = pathname === '/' ? 'index.html' : path.extname(pathname) ? pathname.slice(1) : `${pathname.slice(1)}.html`;
      await access(path.join(site, destination));
    }
    const schema = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    assert.equal(schema['@graph'][0]['@type'], 'WebPage');
    const crumbs = schema['@graph'][1].itemListElement;
    assert.equal(crumbs.at(-1).item, schema['@graph'][0].url);
    assert.deepEqual(crumbs.map(c => c.position), crumbs.map((_, i) => i + 1));
  }
});

test('provider-specific limits remain visible instead of implying complete parity', () => {
  const get = id => pages.find(([file]) => file === `providers/${providers.find(p => p.id === id).slug}.html`)[1];
  assert(get('spotify').includes('unpublished'));
  assert(get('x').includes('ROAS are not normalized'));
  assert(get('linkedin').includes('no native ad-group entity'));
  assert(get('pinterest').includes('maximum 90-day'));
  assert(get('snapchat').includes('swipes'));
  assert(get('apple').includes('Upload only the public key'));
});
