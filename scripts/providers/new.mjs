import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function scaffold(root, id) {
  if (!id || !/^[a-z][a-z0-9]{0,39}$/.test(id) || ['ga4', 'gsc', 'demo', 'mock', 'constructor'].includes(id)) {
    throw new Error('Choose an unused lowercase provider ID, e.g. pnpm provider:new example');
  }
  const dir = join(root, 'packages', id);
  const symbol = id[0].toUpperCase() + id.slice(1);
  const template = file => readFileSync(join(root, 'packages/gravity', file), 'utf8');
  const pkg = JSON.parse(template('package.json'));
  pkg.name = '@adport/provider-' + id;
  pkg.description = symbol + ' provider for Adport';
  pkg.repository.directory = 'packages/' + id;
  pkg.keywords = ['adport', 'mcp', 'advertising', id];
  pkg.private = true;
  // Exclusive creation avoids overwriting an existing package or following a symlink.
  mkdirSync(dir);
  const write = (path, text) => writeFileSync(join(dir, path), text, { flag: 'wx' });
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'test'));
  write('package.json', JSON.stringify(pkg, null, 2) + '\n');
  write('tsconfig.json', template('tsconfig.json'));
  write('README.md', `# ${symbol} provider

Follow the [provider guide](../../docs/adding-a-provider.md). Remove the private flag
only after implementing credentials, wire tests and registration.
`);
  write('src/index.ts', `import type { CredentialStore, ProviderModule } from '@adport/core';
export { ${symbol}Provider } from './provider.js';

export async function create${symbol}Module(_store: CredentialStore): Promise<ProviderModule | undefined> {
  // Resolve credentials before constructing the provider. Skip disconnected accounts.
  return undefined;
}
`);
  write('src/provider.ts', `import { AdportError, type AdProvider } from '@adport/core';

export class ${symbol}Provider implements AdProvider {
  readonly id = '${id}';
  capabilities() { return { serverDryRun: false, reporting: false }; }
  async listAccounts() { return []; }
  async report(): Promise<never> { throw new AdportError('INVALID_INPUT', 'Reporting is unavailable.'); }
  async previewWrite(): Promise<never> { throw new AdportError('POLICY_VIOLATION', 'Read only.'); }
  async applyWrite(): Promise<never> { throw new AdportError('POLICY_VIOLATION', 'Read only.'); }
}
`);
  write('test/provider.test.ts', `import { expect, it } from 'vitest';
import { ${symbol}Provider } from '../src/index.js';

it('starts read only', async () => {
  const provider = new ${symbol}Provider();
  expect(provider.id).toBe('${id}');
  await expect(provider.previewWrite()).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
  await expect(provider.applyWrite()).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
});
`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  scaffold(process.cwd(), process.argv[2]);
  console.log("Created a private starter. Run pnpm --filter './packages/**' install and follow docs/adding-a-provider.md.");
}
