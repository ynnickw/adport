import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const plugin = 'plugins/ads-autopilot/';
const skill = `${plugin}skills/ads-autopilot/`;
const read = path => readFileSync(root + path, 'utf8');
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', plugin], { cwd: root, encoding: 'utf8' }).trim().split('\n');

test('the skill follows the Agent Skills limits and matches its plugin', () => {
  const [, frontmatter, body] = read(`${skill}SKILL.md`).match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  const field = name => frontmatter.match(new RegExp(`^${name}: (.*)$`, 'm'))[1];
  assert.equal(field('name'), 'ads-autopilot');
  assert(field('description').length <= 1024);
  assert(field('compatibility').length <= 500);
  assert(body.split('\n').length < 500);
  const manifest = JSON.parse(read(`${plugin}.claude-plugin/plugin.json`));
  assert.equal(manifest.name, 'ads-autopilot');
  assert(frontmatter.includes(`version: "${manifest.version}"`));
  for (const entry of JSON.parse(read('.claude-plugin/marketplace.json')).plugins) {
    assert.equal(JSON.parse(read(`${entry.source.slice(2)}/.claude-plugin/plugin.json`)).name, entry.name);
  }
});

test('every reference file is reachable from SKILL.md', () => {
  const entry = read(`${skill}SKILL.md`);
  for (const file of files.filter(file => file.startsWith(`${skill}references/`))) {
    assert(entry.includes(`(${file.slice(skill.length)})`), file);
  }
});

test('every Adport tool named in the skill exists', () => {
  const known = new Set(JSON.parse(read('packages/mcp/test/fixtures/connected-tool-catalog.json')).map(tool => tool.name));
  // That catalog leaves out tools for one surface, such as local MCP or Cloud.
  const quoted = execFileSync('git', ['grep', '-hoE', "'[a-z0-9]+(_[a-z0-9]+)+'", '--', 'packages/*/src/*.ts'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
  for (const name of quoted.split('\n')) known.add(name.replaceAll("'", ''));
  const prefixes = /^(?:google|meta|microsoft|linkedin|openai|tiktok|accounts|capabilities|audit|alerts?|scheduled)_/;
  const named = files.filter(file => file.endsWith('.md')).flatMap(file =>
    [...read(file).matchAll(/`([a-z0-9]+(?:_[a-z0-9]+)+)`/g)].map(match => match[1]).filter(name => prefixes.test(name)).map(name => [name, file]));
  assert(named.length > 20);
  for (const [name, file] of named) if (name !== 'account_id') assert(known.has(name), `${file}: ${name}`);
});

test('the limit, math and search term scripts pass their tests', t => {
  const python = ['python3', 'python'].find(name => spawnSync(name, ['-c', 'import sys; sys.exit(sys.version_info < (3, 9))']).status === 0);
  if (!python) return t.skip('Python 3.9 or newer is not installed');
  const result = spawnSync(python, ['-m', 'unittest', 'discover', '-s', `${plugin}tests`], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
