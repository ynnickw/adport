import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '../..');
const read = file => JSON.parse(readFileSync(join(root, file), 'utf8'));

test('hosted assistant configurations use the Adport MCP endpoint', () => {
  for (const file of [
    'mcp.json',
    'gemini-extension.json',
    'integrations/kiro/mcp.json',
    'plugins/adport/.mcp.json',
    'plugins/adport-codex/.mcp.json',
    'plugins/antigravity/mcp_config.json',
  ]) {
    const server = read(file).mcpServers.adport;
    const key = file.endsWith('mcp_config.json') ? 'serverUrl' : 'url';
    assert.equal(server[key], 'https://app.adport.dev/mcp', file);
  }
});

test('plugin icons, skills and MCP files resolve from their installation roots', () => {
  const cursor = read('.cursor-plugin/plugin.json');
  const codex = read('plugins/adport-codex/.codex-plugin/plugin.json');
  const antigravity = read('plugins/antigravity/plugin.json');
  for (const file of [
    cursor.logo, cursor.mcpServers, join(cursor.skills, 'adport/SKILL.md'),
    join('plugins/adport-codex', codex.interface.logo),
    join('plugins/adport-codex', codex.interface.composerIcon),
    join('plugins/adport-codex', codex.skills, 'adport/SKILL.md'),
    join('plugins/adport-codex', codex.mcpServers),
    join('plugins/antigravity', antigravity.logo),
    'plugins/antigravity/skills/adport/SKILL.md',
  ]) {
    assert(statSync(join(root, file)).isFile(), file);
  }
});
