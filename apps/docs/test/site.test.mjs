import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { linkResolver, readTokens, render } from '../markdown.mjs';
import { movedToGitHub, navigation } from '../navigation.mjs';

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
  const ids = Object.fromEntries(Object.entries(html).map(([slug, page]) => [slug, new Set([...page.matchAll(/ id="([^"]+)"/g)].map(match => match[1]))]));
  for (const [slug, page] of Object.entries(html)) {
    for (const [, href] of page.matchAll(/<a [^>]*href="([/#][^"]*)"/g)) {
      const [target, anchor] = href.startsWith('#') ? [slug, href.slice(1)] : href.slice(1).split('#');
      assert.ok(target in html, `${slug} links to ${href}`);
      if (anchor) assert.ok(ids[target].has(decodeURIComponent(anchor)), `${slug} links to ${href}`);
    }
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
