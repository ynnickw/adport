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
    assert.throws(() => checkBoundaries(root), /use package exports/);
    source("import { cloud } from '@adport/cloud/lib/shared';");
    assert.throws(() => checkBoundaries(root), /private workspace/);
    source("import '@adport/integrations/shopify';");
    assert.throws(() => checkBoundaries(root), /hosted integrations/);
    source("export * from '../../../integrations/shared/report.mjs';");
    assert.throws(() => checkBoundaries(root), /use package exports/);
    source('export const ok = true;');
    manifest({ ...core, devDependencies: { '@adport/integrations': '*' } });
    assert.throws(() => checkBoundaries(root), /hosted integrations/);
    manifest(core);
    const pin = ref => writeFileSync(path.join(root, 'apps/cloud/package.json'), JSON.stringify({
      ...cloud, dependencies: { '@adport/integrations': 'https://codeload.github.com/ynnickw/adport-integrations/tar.gz/' + ref },
    }));
    pin('main');
    assert.throws(() => checkBoundaries(root), /immutable commit/);
    pin('a'.repeat(40));
    assert.equal(checkBoundaries(root), 1);
    const app = body => writeFileSync(path.join(root, 'apps/cloud/proxy.ts'), body);
    app("import '../../packages/core/src/index.js';");
    assert.throws(() => checkBoundaries(root), /use package exports/);
    app("import '../../integrations/reporting/hubspot/sales.mjs';");
    assert.throws(() => checkBoundaries(root), /use package exports/);
    app("import '@adport/core'; import '@adport/integrations/shopify';");
    assert.equal(checkBoundaries(root), 1);
    manifest({ ...core, license: 'AGPL-3.0-only' });
    assert.throws(() => checkBoundaries(root), /Apache-2.0/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
