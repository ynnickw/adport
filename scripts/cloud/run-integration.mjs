// Run the opt-in Cloud suites against a newly created, isolated Supabase stack.
// Never reset, stop, or reuse a developer's existing Adport database.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const project = 'adport_ci_' + randomBytes(6).toString('hex');
const scratch = mkdtempSync(path.join(tmpdir(), 'adport-cloud-ci-'));
const runtime = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'CI', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS']
  .filter(key => process.env[key]).map(key => [key, process.env[key]]));
// Supabase status/start can print local credentials. Its error output is
// relayed only with keys, tokens and connection passwords removed.
const redact = text => text
  .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted]')
  .replace(/\bsb_(secret|publishable)_[\w-]+/g, 'sb_$1_[redacted]')
  .replace(/(\w+:\/\/[^\s:/@]+:)[^\s@]+@/g, '$1[redacted]@')
  .replace(/\b((?:\w+_)?(?:key|secret|password|token)\b["']?\s*[:=]\s*)\S+/gi, '$1[redacted]');
const command = (name, args, options = {}) => {
  const result = spawnSync(name, args, { cwd: root, env: runtime, encoding: 'utf8', stdio: 'pipe', maxBuffer: 32 * 1024 * 1024, ...options });
  if (result.status !== 0 || result.error) {
    if (options.stdio !== 'inherit') {
      const output = result.stderr?.slice(-3000) ?? '';
      console.error(name === 'supabase' ? redact(output) : output);
    }
    throw new Error(name + ' ' + args.slice(0, 2).join(' ') + ' failed (' + (result.status ?? result.error?.message) + ').');
  }
  return result.stdout;
};
async function freePort(preferred = 0) {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(preferred, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}
let app;
let started = false;
let exitCode = 1;
try {
  for (const file of ['', 'apps/cloud/'].flatMap(dir => ['.env', '.env.local', '.env.production', '.env.production.local', '.env.test', '.env.test.local'].map(name => dir + name))) {
    if (existsSync(path.join(root, file))) throw new Error('Use a clean checkout for integration tests; found ' + file);
  }
  mkdirSync(path.join(scratch, 'supabase'));
  for (const file of ['config.toml', 'migrations', 'templates', 'seed.sql']) {
    cpSync(path.join(root, 'supabase', file), path.join(scratch, 'supabase', file), { recursive: true });
  }
  const configPath = path.join(scratch, 'supabase/config.toml');
  let config = readFileSync(configPath, 'utf8').replace(/^project_id\s*=.*$/m, 'project_id = "' + project + '"');
  // Prefer a dedicated known range used by the existing selection tests, never a running stack.
  let base;
  for (const candidate of [58320, 56320, 55320]) {
    try {
      await Promise.all([0, 1, 2, 3, 4, 7, 9].map(offset => freePort(candidate + offset)));
      base = candidate;
      break;
    } catch { /* try another unoccupied range */ }
  }
  if (!base) throw new Error('No free disposable Supabase port range; existing stacks were left untouched.');
  config = config.replace(/^(port|shadow_port)\s*=\s*553(2[0-9])\s*$/gm, (_, key, number) => key + ' = ' + (base + Number(number) - 20));
  config = config.replace(/^inspector_port\s*=.*$/m, 'inspector_port = ' + await freePort());
  writeFileSync(configPath, config);
  console.log('Starting isolated local stack ' + project + ' on API port ' + (base + 1) + '.');
  started = true;
  const start = ['start', '--workdir', scratch, '--exclude', 'studio,postgres-meta,imgproxy,edge-runtime,logflare,vector,supavisor'];
  try {
    command('supabase', start);
  } catch (error) {
    // Image pulls and container health checks on hosted runners fail now and
    // then. Remove this project's partial stack and try once more; a broken
    // migration fails the same way twice.
    console.error(error.message + ' Retrying once with a clean stack.');
    spawnSync('supabase', ['stop', '--workdir', scratch, '--project-id', project, '--no-backup'], { cwd: root, env: runtime, stdio: 'ignore' });
    command('supabase', start);
  }
  const status = JSON.parse(command('supabase', ['status', '--workdir', scratch, '-o', 'json']));
  const url = status.API_URL;
  const dbUrl = status.DB_URL;
  if (!url || !dbUrl || new URL(url).hostname !== '127.0.0.1' || new URL(dbUrl).hostname !== '127.0.0.1'
    || Number(new URL(dbUrl).port) !== base + 2 || Number(new URL(url).port) !== base + 1) throw new Error('Unexpected local stack endpoints.');
  const publicKey = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
  const secretKey = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
  if (!publicKey || !secretKey) throw new Error('Local stack keys missing from status.');
  const port = await freePort();
  const baseUrl = 'http://127.0.0.1:' + port;
  const fixtureDb = name => {
    command('docker', ['exec', 'supabase_db_' + project, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE DATABASE ' + name]);
    const target = new URL(dbUrl);
    target.pathname = '/' + name;
    return target.href;
  };
  const auditUrl = fixtureDb('adport_audit_fixture');
  const redditUrl = fixtureDb('adport_reddit_catalog_scope_qa');
  const tiktokUrl = fixtureDb('adport_catalog_scope_qa');
  const env = {
    ...runtime, NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publicKey,
    SUPABASE_SECRET_KEY: secretKey, SUPABASE_DB_URL: dbUrl, ADPORT_DB_ROLE: 'adport_backend',
    ADPORT_CLOUD_BASE_URL: baseUrl, ADPORT_CLOUD_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    ADPORT_API_KEY_PEPPER: randomBytes(32).toString('hex'), ADPORT_MCP_OAUTH_SIGNING_KEY: randomBytes(32).toString('base64'),
    ADPORT_CI_INTEGRATION: '1', ADPORT_RUN_DATABASE_TESTS: '1', ADPORT_SELECTION_TEST_DATABASE_URL: dbUrl,
    ADPORT_AUDIT_TEST_DATABASE_URL: auditUrl, ADPORT_HTTP_TEST_BASE_URL: baseUrl,
    ADPORT_REDDIT_CATALOG_DISPOSABLE_DB_URL: redditUrl, ADPORT_REDDIT_CATALOG_DISPOSABLE_DB: '1',
    ADPORT_CATALOG_DISPOSABLE_DB_URL: tiktokUrl, ADPORT_CATALOG_DISPOSABLE_DB: '1',
  };
  command('pnpm', ['build:oss'], { env, stdio: 'inherit' });
  command('pnpm', ['--filter', '@adport/cloud', 'build:standalone'], { env, stdio: 'inherit' });
  app = spawn(process.execPath, ['apps/cloud/.next/standalone/apps/cloud/server.js'], { cwd: root, env: { ...env, PORT: String(port), HOSTNAME: '127.0.0.1' }, stdio: 'inherit' });
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (app.exitCode !== null) throw new Error('Cloud server exited before readiness.');
    try {
      const response = await fetch(baseUrl + '/api/v1/accounts', { signal: AbortSignal.timeout(2000) });
      if (response.status === 401) break;
    } catch { /* wait for the newly started server */ }
    if (Date.now() > deadline) throw new Error('Cloud server did not become ready.');
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  command('pnpm', ['--filter', '@adport/cloud', 'exec', 'vitest', 'run', '--maxWorkers=1', 'database', 'integration'], { env, stdio: 'inherit' });
  exitCode = 0;
} finally {
  app?.kill('SIGTERM');
  if (started) {
    // Only this uniquely named, newly created test project may be removed.
    const result = spawnSync('supabase', ['stop', '--workdir', scratch, '--project-id', project, '--no-backup'], { env: runtime, encoding: 'utf8' });
    if (result.status !== 0) {
      console.error('Could not clean up disposable project ' + project + '; no other stacks were touched.');
      exitCode = 1;
    }
  }
  rmSync(scratch, { recursive: true, force: true });
  process.exitCode = exitCode;
}
