import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const script = path.join(import.meta.dirname, 'check-public-tree.mjs');
const ignore = readFileSync(path.join(import.meta.dirname, '../../.gitignore'), 'utf8');

test('public-tree guard ignores private local agent files and rejects tracked copies', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'adport-public-tree-'));
  try {
    execFileSync('git', ['init', '--quiet'], { cwd });
    const files = [
      '.agents/skills/example/SKILL.md',
      '.claude/settings.json',
      '.codex/context.md',
      'AGENTS.md',
      'skills-lock.json',
      '.mcp.json',
    ];
    writeFileSync(path.join(cwd, '.gitignore'), ignore);
    for (const file of [...files, 'apps/cloud/AGENTS.md', 'plugins/adport/README.md']) {
      mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      writeFileSync(path.join(cwd, file), 'synthetic fixture\n');
    }
    const check = () => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
    assert.equal(check().status, 0);
    for (const file of ['apps/cloud/public/review/demo.mp4', 'docs/maintainers/connectors/submission/listing.md']) {
      mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      writeFileSync(path.join(cwd, file), 'fixture');
      files.push(file);
    }
    execFileSync('git', ['add', '--force', '--', ...files], { cwd });
    const result = check();
    assert.equal(result.status, 1);
    for (const file of files) assert(result.stderr.includes(file), file);
    assert(!result.stderr.includes('apps/cloud/AGENTS.md'));
    assert(!result.stderr.includes('plugins/adport/README.md'));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
