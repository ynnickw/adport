import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

// Stands in for supabase, docker and pnpm. Only the first build step takes long.
const tool = `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
appendFileSync(path.join(__dirname, 'calls.log'), [path.basename(__filename), ...args].join(' ') + '\\n');
if (args[0] === 'status') {
  const config = readFileSync(path.join(args[args.indexOf('--workdir') + 1], 'supabase/config.toml'), 'utf8');
  const [api, database] = [...config.matchAll(/^port = (\\d+)$/gm)].map(match => match[1]);
  console.log(JSON.stringify({ API_URL: 'http://127.0.0.1:' + api, DB_URL: 'postgresql://postgres:postgres@127.0.0.1:' + database + '/postgres', PUBLISHABLE_KEY: 'public', SECRET_KEY: 'secret' }));
}
if (args[0] === 'build:oss') setTimeout(() => {}, 60_000);
`;

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`${signal} during the build removes the disposable stack once`, { timeout: 30_000 }, async t => {
    const directory = mkdtempSync(path.join(tmpdir(), 'adport-run-integration-test-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const [scripts, supabase, bin, temporary] = ['scripts/cloud', 'supabase', 'bin', 'tmp'].map(name => path.join(directory, name));
    cpSync(import.meta.dirname, scripts, { recursive: true });
    for (const folder of [path.join(supabase, 'migrations'), path.join(supabase, 'templates'), bin, temporary]) mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(supabase, 'config.toml'), 'project_id = "adport"\n[api]\nport = 55321\n[db]\nport = 55322\n');
    writeFileSync(path.join(supabase, 'seed.sql'), '');
    writeFileSync(path.join(scripts, 'disposable-ports.json'), JSON.stringify({ preferredBases: [47600, 47620, 47640, 47660], legacyBases: [] }));
    for (const name of ['supabase', 'docker', 'pnpm']) {
      writeFileSync(path.join(bin, name), tool);
      chmodSync(path.join(bin, name), 0o755);
    }
    const log = path.join(bin, 'calls.log');
    const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];

    const run = spawn(process.execPath, [path.join(scripts, 'run-integration.mjs')], { env: { PATH: bin, TMPDIR: temporary }, stdio: 'ignore' });
    t.after(() => run.kill('SIGKILL'));
    const closed = once(run, 'close');
    while (!calls().includes('pnpm build:oss')) {
      assert.equal(run.exitCode, null, calls().join('\n'));
      await sleep(50);
    }
    run.kill(signal);
    assert.deepEqual(await closed, [1, null]);
    assert.equal(calls().at(-1).split(' ').slice(0, 2).join(' '), 'supabase stop');
    assert.equal(calls().filter(call => call.startsWith('supabase stop')).length, 1);
    assert.deepEqual(readdirSync(temporary).filter(name => name.startsWith('adport-cloud-ci-')), []);
  });
}
