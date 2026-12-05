import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const site = fileURLToPath(new URL('../../website/', import.meta.url));
const files = (await readdir(site, { recursive: true })).filter(file => file.endsWith('.html'));
const blockOf = html => html.match(/<!-- featured-on:start -->[\s\S]*?<!-- featured-on:end -->/)?.[0];

test('all public pages expose the same directory embeds before any JavaScript runs', async () => {
  const canonical = blockOf(await readFile(path.join(site, 'index.html'), 'utf8'));
  assert(canonical);
  const lists = [...canonical.matchAll(/<ul\b[^>]*class="featured-on-list"[^>]*>([\s\S]*?)<\/ul>/g)];
  assert.equal(lists.length, 1, 'keep a single canonical list in the initial HTML');
  assert(!/featured-on-controls|data-featured-(?:prev|next|pause|expand)|View all/.test(canonical), 'the marquee must not have visible navigation');
  const links = [...lists[0][1].matchAll(/<a\b[^>]*href="(https:\/\/[^"]+)"[^>]*>/g)];
  assert(links.length >= 62, 'keep all existing directory backlinks');
  assert.equal(new Set(links.map(link => link[1])).size, links.length);
  for (const [tag] of lists[0][0].matchAll(/<(?:ul|li|a|img)\b[^>]*>/g)) {
    assert(!/aria-hidden="true"|\bhidden\b|tabindex="-1"|data-(?:href|src)=/.test(tag), tag);
  }
  for (const [, source] of lists[0][1].matchAll(/<img\b[^>]*src="([^"]+)"/g)) {
    assert(source.startsWith('https://'), source);
  }
  // These embeds have intentionally different link attributes.
  assert(canonical.includes('<a href="https://aiagentslisting.com/adport"><img src="https://aiagentslisting.com/adport/badge.svg?theme=light"'));
  assert(canonical.includes('data-shipboost-badge="free-launch"'));
  assert(canonical.includes('href="https://codetrendy.com/?utm_source=adport.dev&utm_medium=badge" target="_blank" rel="nofollow noopener noreferrer"'));
  for (const file of files) {
    const html = await readFile(path.join(site, file), 'utf8');
    assert.equal(blockOf(html), canonical, file);
    assert.equal((html.match(/src="\/featured-on.js"/g) ?? []).length, 1, file);
  }
});
