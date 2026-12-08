import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { probeDockerPort, startDisposableStack } from './disposable-stack.mjs';
import ports from './disposable-ports.json' with { type: 'json' };

const config = readFileSync(new URL('../../supabase/config.toml', import.meta.url), 'utf8')
  .replace(/^project_id\s*=.*$/m, 'project_id = "adport_ci_test"');
const busy = () => Object.assign(new Error('address already in use'), { code: 'EADDRINUSE' });
const fixture = (overrides = {}) => {
  const events = [], configs = [], probes = [], reports = [];
  return { events, configs, probes, reports, options: {
    config,
    configure: (config, base) => { configs.push(config); events.push('configure:' + base); },
    start: () => { events.push('start'); },
    stop: () => { events.push('stop'); },
    probe: async port => { probes.push(port); },
    report: message => reports.push(message),
    ...overrides,
  } };
};

function assertPorts(config, base) {
  const assigned = [...config.matchAll(/^(?:port|shadow_port|inspector_port)\s*=\s*(\d+)\s*$/gm)].map(match => Number(match[1])).sort((a, b) => a - b);
  assert.deepEqual(assigned, [0, 1, 2, 3, 4, 5, 7, 9].map(offset => base + offset));
  assert.match(config, /^project_id = "adport_ci_test"$/m);
}

test('uses a preferred range and remaps all configured ports', async () => {
  const { options, configs, events, probes } = fixture();
  const base = await startDisposableStack(options);
  assert.equal(base, 18320);
  assertPorts(configs[0], base);
  assert.deepEqual(probes, [0, 1, 2, 3, 4, 5, 7, 9].map(offset => base + offset));
  assert.deepEqual(events, ['configure:18320', 'start']);
});

test('skips a range occupied before startup without stopping another stack', async () => {
  const { options, events, configs } = fixture({ probe: async port => { if (port === 18322) throw busy(); } });
  assert.equal(await startDisposableStack(options), 16320);
  assert.deepEqual(events, ['configure:16320', 'start']);
  assertPorts(configs[0], 16320);
});

test('cleans up after a startup collision and regenerates config for a fresh range', async () => {
  const { options, events, configs, reports } = fixture();
  options.start = () => {
    events.push('start');
    if (configs.length === 1) throw busy();
  };
  // A previously free range can also become occupied during startup/pulls.
  options.probe = async port => { if (port === 16322) throw busy(); };
  assert.equal(await startDisposableStack(options), 58320);
  assert.deepEqual(events, ['configure:18320', 'start', 'stop', 'configure:58320', 'start']);
  assertPorts(configs[0], 18320);
  assertPorts(configs[1], 58320);
  assert.match(reports[0], /retrying once on a different port range/);
});

test('startup failures are retried at most once, regardless of remaining free ports', async () => {
  const { options, events } = fixture();
  options.start = () => { events.push('start'); throw new Error('migration failed'); };
  await assert.rejects(startDisposableStack(options), /migration failed/);
  assert.deepEqual(events, ['configure:18320', 'start', 'stop', 'configure:16320', 'start']);
});

test('does not start or stop any stack when all ranges are already occupied', async () => {
  const { options, events } = fixture({ probe: async () => { throw busy(); } });
  await assert.rejects(startDisposableStack(options), /No free disposable Supabase port range/);
  assert.deepEqual(events, []);
});

test('never retries on the first range if no alternative is available', async () => {
  const { options, events } = fixture({ probe: async port => { if (port < 18320 || port > 18329) throw busy(); } });
  options.start = () => { events.push('start'); throw busy(); };
  await assert.rejects(startDisposableStack(options), /No free disposable Supabase port range/);
  assert.deepEqual(events, ['configure:18320', 'start', 'stop']);
});

test('refuses another startup if cleanup fails', async () => {
  const { options, events } = fixture();
  options.start = () => { events.push('start'); throw busy(); };
  options.stop = () => { events.push('stop'); throw new Error('cleanup failed'); };
  await assert.rejects(startDisposableStack(options), /cleanup failed/);
  assert.deepEqual(events, ['configure:18320', 'start', 'stop']);
});

test('configured fallback ranges preserve the existing explicit test port choices', () => {
  assert.deepEqual(ports.legacyBases, [58320, 56320, 55320]);
});

test('Docker port probes detect a listening IPv4 socket', async () => {
  const server = createServer();
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await assert.rejects(probeDockerPort(server.address().port), { code: 'EADDRINUSE' });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Docker port probes detect a wildcard listener even when loopback can bind', async () => {
  const server = createServer();
  try {
    server.listen(0, '0.0.0.0');
    await once(server, 'listening');
    await assert.rejects(probeDockerPort(server.address().port), { code: 'EADDRINUSE' });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Docker port probes also detect a listening IPv6 socket when available', async t => {
  const server = createServer();
  try {
    server.listen({ port: 0, host: '::1', ipv6Only: true });
    try {
      await once(server, 'listening');
    } catch (error) {
      if (!['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EPROTONOSUPPORT'].includes(error.code)) throw error;
      t.skip('IPv6 unavailable');
      return;
    }
    await assert.rejects(probeDockerPort(server.address().port), { code: 'EADDRINUSE' });
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
});
