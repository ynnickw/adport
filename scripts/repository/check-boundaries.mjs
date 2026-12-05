import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export function checkBoundaries(root) {
  const read = file => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
  const workspaces = ['packages', 'apps'].flatMap(folder =>
    readdirSync(path.join(root, folder), { withFileTypes: true }).filter(entry => entry.isDirectory())
      .map(entry => ({ dir: path.join(folder, entry.name), manifest: read(path.join(folder, entry.name, 'package.json')) })));
  const cloud = workspaces.find(entry => entry.dir === path.join('apps', 'cloud'));
  assert(cloud?.manifest.private && cloud.manifest.license === 'AGPL-3.0-only', 'Cloud must be private to npm and AGPL-3.0-only.');
  const privateNames = new Set(workspaces.filter(entry => entry.manifest.private).map(entry => entry.manifest.name));
  const packages = workspaces.filter(entry => !entry.manifest.private);
  for (const { dir, manifest } of packages) {
    assert(dir.startsWith('packages/'), 'Public npm packages must live under packages/.');
    assert.equal(manifest.license, 'Apache-2.0', manifest.name + ': public package must remain Apache-2.0.');
    for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
      for (const dep of Object.keys(manifest[section] ?? {})) {
        assert(!privateNames.has(dep), manifest.name + ': cannot depend on private workspace ' + dep);
        assert(!/^(next|stripe|postgres|@supabase\/.*)$/.test(dep), manifest.name + ': Cloud infrastructure dependency ' + dep);
      }
    }
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', dir + '/src'], { cwd: root, encoding: 'utf8' }).split('\0').filter(file => /\.[cm]?[jt]sx?$/.test(file));
    for (const file of new Set(files)) {
      const source = readFileSync(path.join(root, file), 'utf8');
      for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)['"]([^'"]+)['"]/g)) {
        const specifier = match[1];
        assert(!privateNames.has(specifier.split('/').slice(0, 2).join('/')), file + ': imports private workspace');
        if (!specifier.startsWith('.')) continue;
        const target = path.resolve(root, path.dirname(file), specifier);
        for (const boundary of ['apps', 'supabase']) {
          const forbidden = path.join(root, boundary);
          assert(target !== forbidden && !target.startsWith(forbidden + path.sep), file + ': imports Cloud deployment source');
        }
      }
    }
  }
  return packages.length;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const root = path.resolve(import.meta.dirname, '../..');
  console.log('OSS boundary verified: ' + checkBoundaries(root) + ' Apache-2.0 public packages and separate AGPL Cloud application.');
}
