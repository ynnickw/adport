import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkBoundaries } from './check-boundaries.mjs';

test('OSS boundary rejects private and infrastructure dependencies and cross-boundary imports', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'adport-boundaries-'));
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: root });
    mkdirSync(path.join(root, 'apps/cloud'), { recursive: true });
    mkdirSync(path.join(root, 'packages/core/src'), { recursive: true });
    const cloud = { name: '@adport/cloud', private: true, license: 'AGPL-3.0-only' };
    const core = { name: '@adport/core', license: 'Apache-2.0' };
    const manifest = entry => writeFileSync(path.join(root, 'packages/core/package.json'), JSON.stringify(entry));
    writeFileSync(path.join(root, 'apps/cloud/package.json'), JSON.stringify(cloud));
    manifest(core);
    const source = body => writeFileSync(path.join(root, 'packages/core/src/index.ts'), body);
    source('export const ok = true;');
    assert.equal(checkBoundaries(root), 1);
    manifest({ ...core, dependencies: { '@adport/cloud': 'workspace:*' } });
    assert.throws(() => checkBoundaries(root), /private workspace/);
    manifest({ ...core, optionalDependencies: { stripe: '1.0.0' } });
    assert.throws(() => checkBoundaries(root), /Cloud infrastructure/);
    manifest(core);
    source("import { cloud } from '../../../apps/cloud/shared';");
    assert.throws(() => checkBoundaries(root), /Cloud deployment source/);
    source("import { cloud } from '@adport/cloud/lib/shared';");
    assert.throws(() => checkBoundaries(root), /private workspace/);
    manifest({ ...core, license: 'AGPL-3.0-only' });
    assert.throws(() => checkBoundaries(root), /Apache-2.0/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
