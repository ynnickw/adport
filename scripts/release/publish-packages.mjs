import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { checkVersions, isNewerVersion, registryHasVersion, releaseChannel } from './release-utils.mjs';
import { isExistingVersionConflict, npmErrorCode, registryCommandError, registryFetchArgs, registryWaitMs, retryRegistry } from './registry-retry.mjs';

function packForNpm(folder, env, run) {
  const dir = mkdtempSync(path.join(tmpdir(), 'adport-oidc-publish-'));
  try {
    const result = run('pnpm', ['pack', '--pack-destination', dir], { cwd: folder, env, encoding: 'utf8', timeout: 120000 });
    if (result.status !== 0 || result.error) throw registryCommandError(result, 'Packing public workspace');
    const tarballs = readdirSync(dir).filter(file => file.endsWith('.tgz'));
    if (tarballs.length !== 1) throw new Error('Expected exactly one packed npm archive.');
    return { tarball: path.join(dir, tarballs[0]), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

export async function publishPackages({ version, packages, env = process.env, run = spawnSync, pack = packForNpm, log = console.log, now = Date.now, timeoutMs = registryWaitMs, wait }) {
  if (env.NODE_AUTH_TOKEN || env.NPM_TOKEN) throw new Error('OIDC publishing must not receive a registry token.');
  if (env.GITHUB_ACTIONS !== 'true' || !env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
    throw new Error('GitHub Actions OIDC credentials are required for trusted publishing.');
  }
  const anonymousEnv = { ...env };
  delete anonymousEnv.ACTIONS_ID_TOKEN_REQUEST_URL;
  delete anonymousEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  const deadline = now() + timeoutMs;
  for (const { folder, manifest } of packages) {
    const name = `${manifest.name}@${version}`;
    const readVersion = () => {
      const result = run('npm', ['view', name, 'version', '--json', ...registryFetchArgs], { encoding: 'utf8', env: anonymousEnv, timeout: 30000 });
      try { return registryHasVersion(result, version); } catch {
        throw registryCommandError(result, `Registry lookup for ${name}`);
      }
    };
    const readChannel = () => {
      const channel = releaseChannel(version);
      if (channel !== 'latest') return channel;
      const result = run('npm', ['view', manifest.name, 'dist-tags.latest', '--json', ...registryFetchArgs], { encoding: 'utf8', env: anonymousEnv, timeout: 30000 });
      if (npmErrorCode(result) === 'E404') return channel;
      if (result.status !== 0 || result.error) throw registryCommandError(result, `Registry lookup for ${manifest.name}`);
      return isNewerVersion(JSON.parse(result.stdout), version) ? 'previous' : channel;
    };
    const retryOptions = () => ({ description: name, timeoutMs: Math.max(0, deadline - now()), now, wait, log });
    if (await retryRegistry(readVersion, retryOptions())) {
      log(`Already published: ${name}`);
      continue;
    }
    const channel = await retryRegistry(readChannel, retryOptions());
    if (channel === 'previous') log(`A newer ${manifest.name} is already published. ${name} gets the previous tag, so latest does not move back.`);
    let result;
    // pnpm pack resolves workspace:* to actual registry versions. npm's own CLI
    // performs the trusted-publisher exchange; there is never a token fallback.
    const packed = pack(folder, anonymousEnv, run);
    try {
      result = run('npm', ['publish', packed.tarball, '--access', 'public', '--tag', channel, '--provenance', '--registry=https://registry.npmjs.org'], { cwd: folder, env, encoding: 'utf8', timeout: 120000 });
    } finally {
      packed.cleanup();
    }
    if (result.status === 0 && !result.error) {
      log(`Registry accepted ${name}; public installation still needs verification.`);
      continue;
    }
    if (!isExistingVersionConflict(result)) throw registryCommandError(result, `Publishing ${name}`);
    // A staged version owns this immutable name/version even before public reads see it.
    log(`npm already has ${name}. Waiting for public visibility without another publish request.`);
    await retryRegistry(() => {
      if (readVersion()) return;
      throw Object.assign(new Error(`${name} is not publicly visible yet.`), { retryable: true });
    }, retryOptions());
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { version, packages } = checkVersions(undefined, process.env.RELEASE_TAG);
  if (!process.env.RELEASE_TAG) throw new Error('Release tag is required.');
  await publishPackages({ version, packages });
}
