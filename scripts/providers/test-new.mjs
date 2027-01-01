import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { scaffold } from './new.mjs';

test('scaffolds an unpublished provider without overwriting existing files', t => {
  const root = mkdtempSync(join(tmpdir(), 'adport-provider-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'packages'));
  symlinkSync(resolve('packages/gravity'), join(root, 'packages/gravity'), 'dir');
  for (const id of ['../escape', 'ga4', 'demo', 'a-b', '']) assert.throws(() => scaffold(root, id));
  scaffold(root, 'example');
  assert.throws(() => scaffold(root, 'example'), { code: 'EEXIST' });
  const pkg = JSON.parse(readFileSync(join(root, 'packages/example/package.json')));
  assert.equal(pkg.name, '@adport/provider-example');
  assert.equal(pkg.private, true);
});
