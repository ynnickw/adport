import assert from 'node:assert/strict';
import { test } from 'node:test';
import { docsOnly } from './ci-scope.mjs';

test('only plain documentation changes can skip Cloud and package checks', () => {
  assert.equal(docsOnly(['README.md', 'docs/providers/google.md', 'CONTRIBUTING.md', '.github/CODE_OF_CONDUCT.md', '.github/SUPPORT.md']), true);
  assert.equal(docsOnly([]), false);
  for (const file of ['apps/cloud/app/page.tsx', 'apps/docs/build.mjs', 'docs/input.json',
    'packages/google/README.md', 'pnpm-lock.yaml', '.github/workflows/ci.yml', 'supabase/schema.sql',
    'packages/core/src/provider.ts', 'unknown']) {
    assert.equal(docsOnly(['docs/example.md', file]), false, file);
  }
});
