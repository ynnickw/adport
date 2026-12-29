import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from './operations.mjs';

test('reports tail latency and threshold breaches without copying payloads', () => {
  const events = Array.from({ length: 100 }, (_, i) => ({ environment: 'production', logs: [{ message: JSON.stringify({
    event: 'cloud_operation', surface: 'mcp', provider: 'meta', ms: i + 1, outcome: i < 5 ? 'temporary' : 'ok', payload: 'sensitive',
  }) }] }));
  const report = summarize(events);
  assert.deepEqual(report.rows, [{ group: 'mcp/meta', count: 100, p95: 95, p99: 99, failures: { temporary: 5 } }]);
  assert.equal(report.alerts.length, 1);
  assert.ok(!JSON.stringify(report).includes('sensitive'));
});
test('missing evidence and stale jobs do not appear healthy', () => {
  assert.equal(summarize([]).alerts.length, 1);
  const report = summarize([{ environment: 'production', timestamp: 1000, message: '{"event":"monitoring_run","ms":250000,"retrying":1}' }], 6001000);
  assert.equal(report.cronAgeMinutes, 100);
  assert.equal(report.alerts.length, 3);
  const failure = summarize([{ environment: 'production', timestamp: 1000, message: '{"event":"monitoring_run","ms":15,"errors":1}' }], 2000);
  assert.deepEqual(failure.alerts, ['Inspect monitoring failures']);
});
