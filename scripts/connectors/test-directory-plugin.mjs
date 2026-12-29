import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const claude = new URL('../../plugins/adport/', import.meta.url);
const codex = new URL('../../integrations/assistants/codex/', import.meta.url);

test('Claude directory contains only its manifest, connector and user guidance', () => {
  const files = readdirSync(claude, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory());
  assert.equal(files.length, 4);
  for (const file of ['.claude-plugin/plugin.json', '.mcp.json', 'README.md', 'skills/adport/SKILL.md']) {
    const content = readFileSync(new URL(file, claude), 'utf8');
    assert.doesNotMatch(content, /\b(?:npm|npx|pnpm|yarn|install)\b|\.mcp\.json|--plugin-dir|\$[A-Z_]+\b/i);
    if (file.endsWith('.json')) JSON.parse(content);
  }
});

test('Codex and Claude share the hosted endpoint and approval rules', () => {
  for (const file of ['.mcp.json', 'skills/adport/SKILL.md']) {
    assert.equal(readFileSync(new URL(file, claude), 'utf8'), readFileSync(new URL(file, codex), 'utf8'));
  }
});

test('assistant manifests resolve their assets and use the registered remote', () => {
  const root = new URL('../../', import.meta.url);
  const read = path => readFileSync(new URL(path, root), 'utf8');
  const json = path => JSON.parse(read(path));
  const [remote] = json('server.json').remotes;
  assert.equal(remote.url, 'https://app.adport.dev/mcp');
  for (const path of ['gemini-extension.json', 'integrations/assistants/kiro/mcp.json', 'plugins/adport/.mcp.json']) {
    assert.equal(json(path).mcpServers.adport.url, remote.url, path);
  }
  const codexRoot = 'integrations/assistants/codex/';
  const plugin = json(codexRoot + '.codex-plugin/plugin.json');
  assert.equal(json(codexRoot + plugin.mcpServers).mcpServers.adport.url, remote.url);
  assert.equal(read(codexRoot + plugin.skills + '/adport/SKILL.md'), read('plugins/adport/skills/adport/SKILL.md'));
  const cursor = json('.cursor-plugin/plugin.json');
  const agy = json('integrations/assistants/antigravity/plugin.json');
  assert.deepEqual(json(cursor.mcpServers), { mcpServers: { adport: { url: remote.url } } });
  assert.deepEqual(json('integrations/assistants/antigravity/mcp_config.json'), { mcpServers: { adport: { serverUrl: remote.url } } });
  assert.equal(read('integrations/assistants/antigravity/skills/adport/SKILL.md'), read(cursor.skills + '/adport/SKILL.md'));
  assert.equal(cursor.skills, 'plugins/adport/skills');
  for (const path of [cursor.logo, codexRoot + plugin.interface.logo, codexRoot + plugin.interface.composerIcon, 'integrations/assistants/antigravity/' + agy.logo]) {
    assert.match(read(path), /<svg/);
    assert.doesNotMatch(read(path), /<script|<foreignObject|href=/i);
  }
});
