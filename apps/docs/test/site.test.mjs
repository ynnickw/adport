import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { linkResolver, readTokens, render } from '../markdown.mjs';
import { movedToGitHub, navigation } from '../navigation.mjs';
import { styleProblems } from '../style.mjs';

const output = path.resolve(import.meta.dirname, '../.vercel/output');
const site = path.join(output, 'static');
const pages = navigation.flatMap(group => group.pages);
const config = JSON.parse(readFileSync(path.join(output, 'config.json'), 'utf8'));
const file = slug => path.join(site, slug ? `${slug}.html` : 'index.html');
const html = Object.fromEntries(['', ...pages.map(page => page.slug)].map(slug => [slug, readFileSync(file(slug), 'utf8')]));
const follow = url => {
  for (const route of config.routes) {
    if (route.handle) return null;
    const match = !route.continue && url.match(new RegExp(route.src));
    if (match) return route.headers.Location.replace('$1', match[1]);
  }
  return null;
};

test('every page has its own address, title and description', () => {
  assert.equal(new Set(pages.map(page => page.slug)).size, pages.length);
  for (const field of [/<title>(.*?)<\/title>/, /<meta name="description" content="(.*?)">/, /<link rel="canonical" href="(.*?)">/]) {
    const values = Object.values(html).map(page => page.match(field)?.[1]);
    assert.ok(values.every(Boolean));
    assert.equal(new Set(values).size, values.length, String(field));
  }
  for (const page of pages) assert.ok(page.description.length <= 160, `${page.slug}: ${page.description.length}`);
  for (const [slug, page] of Object.entries(html)) assert.equal(page.match(/<h1/g)?.length, 1, slug);
});

test('internal links and anchors reach a page', () => {
  const ids = Object.fromEntries(Object.entries(html).map(([slug, page]) => {
    const all = [...page.matchAll(/ id="([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual(all.filter((id, at) => all.indexOf(id) !== at), [], `${slug} uses an id twice`);
    return [slug, new Set(all)];
  }));
  for (const [slug, page] of Object.entries(html)) {
    for (const [, href] of page.matchAll(/<a [^>]*href="([/#][^"]*)"/g)) {
      const [target, anchor] = href.startsWith('#') ? [slug, href.slice(1)] : href.slice(1).split('#');
      assert.ok(target in html || target.endsWith('.md') && target.slice(0, -3) in html, `${slug} links to ${href}`);
      if (anchor) assert.ok(ids[target].has(decodeURIComponent(anchor)), `${slug} links to ${href}`);
    }
  }
});

const searchIndex = readFileSync(path.join(site, 'search.json'), 'utf8');
const script = readFileSync(path.join(site, 'docs.js'), 'utf8');
/** Opens a built page and runs its script. */
function open(address) {
  const { window } = new JSDOM(html[address.split('#')[0]], { url: `https://docs.adport.dev/${address}`, runScripts: 'outside-only' });
  window.Element.prototype.scrollIntoView = () => {};
  window.fetch = async () => ({ ok: true, json: async () => JSON.parse(searchIndex) });
  window.eval(script);
  const input = window.document.querySelector('input[type="search"]');
  return {
    window, input,
    links: () => [...window.document.querySelectorAll('.results a')],
    async search(query) {
      input.value = query;
      input.dispatchEvent(new window.Event('input'));
      await new Promise(resolve => setTimeout(resolve));
      return this.links().map(link => link.pathname + link.hash);
    },
  };
}

test('the search index has one entry for each page and each of its sections', () => {
  const entries = JSON.parse(searchIndex);
  assert.equal(entries.filter(entry => !entry.heading).length, pages.length);
  assert.equal(new Set(entries.map(entry => entry.url)).size, entries.length);
});

test('search finds titles with a hyphen or slash and opens sections inside tabs', async () => {
  const page = open('quick-start');
  assert.equal((await page.search('self-host'))[0], '/self-hosting');
  assert.ok((await page.search('platform sign-in')).includes('/self-hosting/platform-setup'));
  assert.ok((await page.search('a/b tests')).includes('/platforms/meta-ab-tests'));
  assert.equal((await page.search('cursor'))[0], '/connect-an-assistant#cursor');
});

test('Enter opens the selected search result, and nothing after the field is cleared', async () => {
  const page = open('quick-start');
  const opened = [];
  page.window.document.addEventListener('click', event => { event.preventDefault(); opened.push(event.target.closest('a').pathname); });
  const press = key => page.input.dispatchEvent(new page.window.KeyboardEvent('keydown', { key, bubbles: true }));
  const [first] = await page.search('meta');
  press('Enter');
  assert.deepEqual(opened, [first.split('#')[0]]);
  await page.search('meta');
  await page.search('');
  press('Enter');
  press('ArrowDown');
  press('Enter');
  assert.equal(opened.length, 1);
});

test('a link to a closed section opens it, and a damaged link does not stop the page script', () => {
  const { window } = open('platforms/meta-ab-tests#results');
  assert.equal(window.document.getElementById('results').closest('details').open, true);
  assert.equal(open('quick-start#100%').window.document.querySelector('.search').hidden, false);
});

test('every page follows the writing rules', () => {
  const root = path.resolve(import.meta.dirname, '../../..');
  for (const { source } of pages) assert.deepEqual(styleProblems(readFileSync(path.join(root, source), 'utf8')), [], source);
});

test('the writing rules reject walls of text', () => {
  const problems = markdown => styleProblems(`# T\n\nA summary.\n\n${markdown}\n`).length;
  assert.equal(problems('Short text.'), 0);
  assert.ok(problems('word '.repeat(80)));
  assert.ok(problems(`- ${'word '.repeat(80)}`));
  assert.ok(problems(`| A |\n| --- |\n| ${'word '.repeat(60)} |`));
});

test('every page shows its area, its sidebar entry and its Markdown', () => {
  for (const { slug, area } of navigation.flatMap(group => group.pages.map(page => ({ slug: page.slug, area: group.area })))) {
    assert.ok(html[slug].includes(`aria-current="true">${area}</a>`), slug);
    assert.ok(html[slug].includes(`<a href="/${slug}" aria-current="page">`), slug);
    assert.ok(readFileSync(path.join(site, `${slug}.md`), 'utf8').startsWith('# '), slug);
  }
});

test('GitHub links to repository files exist', () => {
  const root = path.resolve(import.meta.dirname, '../../..');
  for (const [slug, page] of Object.entries(html)) {
    for (const [, target] of page.matchAll(/href="https:\/\/github\.com\/ynnickw\/adport\/(?:blob|edit)\/main\/([^"#]+)/g)) assert.ok(existsSync(path.join(root, target)), `${slug}: ${target}`);
  }
});

test('the sitemap lists exactly the published pages', () => {
  const locations = [...readFileSync(path.join(site, 'sitemap.xml'), 'utf8').matchAll(/<loc>https:\/\/[^/]+\/(.*?)<\/loc>/g)].map(match => match[1]);
  assert.deepEqual(locations.sort(), Object.keys(html).sort());
  const built = readdirSync(site, { recursive: true }).filter(name => name.endsWith('.html') && name !== '404.html').map(name => name === 'index.html' ? '' : name.slice(0, -5));
  assert.deepEqual(built.sort(), Object.keys(html).sort());
});

test('addresses of the first docs site redirect', () => {
  assert.equal(follow('/docs--providers--x.html'), '/platforms/x');
  assert.equal(follow('/docs--providers.html'), '/platforms');
  assert.equal(follow('/docs--cloud--weekly-review.html'), '/weekly-briefing');
  assert.equal(follow('/CONTRIBUTING.html'), '/contributing');
  assert.equal(follow('/packages--gtm--README.html'), '/platforms/google-tag-manager');
  assert.equal(follow('/index.html'), '/');
  assert.equal(follow('/quick-start.html'), '/quick-start');
  assert.equal(follow('/quick-start/'), '/quick-start');
  assert.equal(follow('/quick-start'), null);
  assert.equal(follow('/'), null);
  for (const source of movedToGitHub) assert.match(follow(`/${source.replace('.md', '.html').replaceAll('/', '--')}`), /^https:\/\/github\.com\/ynnickw\/adport\/blob\/main\//);
});

test('old section links into the platform guide still have a target', () => {
  for (const anchor of ['google-ads', 'meta-ads', 'tiktok-ads', 'apple-ads', 'microsoft-advertising', 'reddit-ads']) assert.ok(html.platforms.includes(`id="${anchor}"`), anchor);
});

test('raw HTML and unsafe links in Markdown are not passed through', () => {
  const resolve = linkResolver({ source: 'docs/a.md', pages: [], aliases: {}, repository: 'https://example.com' });
  const { tokens } = readTokens('# T\n\n<script>alert(1)</script>\n\nUse <id>. [x](javascript:alert(1)) [y](b.md#c)\n');
  const result = render(tokens, resolve).html;
  assert.ok(!result.includes('<script'));
  assert.ok(result.includes('&lt;id&gt;'));
  assert.ok(!result.includes('javascript:'));
  assert.ok(result.includes('href="https://example.com/blob/main/docs/b.md#c"'));
});

test('a link to a missing heading fails the build', () => {
  const pages = [{ slug: 'b', source: 'docs/b.md', ...readTokens('# B\n\n## Real\n') }];
  const resolve = linkResolver({ source: 'docs/a.md', pages, aliases: {}, repository: '' });
  assert.equal(resolve('b.md#real'), '/b#real');
  assert.throws(() => resolve('b.md#gone'), /no heading/);
});

test('layout comments become tabs, accordions, cards, callouts and steps', () => {
  const resolve = linkResolver({ source: 'docs/a.md', pages: [], aliases: {}, repository: 'https://example.com' });
  const html = markdown => render(readTokens(`# T\n\n${markdown}\n`).tokens, resolve).html;
  const tabs = html('<!-- tabs -->\n\n### One\n\nFirst\n\n### Two\n\nSecond\n\n<!-- /tabs -->');
  assert.equal(tabs.match(/role="tab"/g).length, 2);
  assert.equal(tabs.match(/role="tabpanel"/g).length, 2);
  assert.equal(html('<!-- accordion -->\n\n### More\n\nText\n\n<!-- /accordion -->').match(/<details/g).length, 1);
  assert.match(html('<!-- cards -->\n- [B](b.md): Text\n<!-- /cards -->'), /class="cards/);
  assert.match(html('> [!WARNING]\n> Careful'), /callout[^>]*warning|warning[^>]*callout/);
  assert.match(html('1. **A.** b\n2. **C.** d'), /class="steps"/);
  assert.throws(() => html('<!-- tabs -->\n\n### One\n\nFirst'));
});
