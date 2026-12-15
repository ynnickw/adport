import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const claude = new URL('../../plugins/adport/', import.meta.url);
const codex = new URL('../../plugins/adport-codex/', import.meta.url);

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
