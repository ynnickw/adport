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

import { unitCosts } from './unit-costs.mjs';
test('missing bills and zero volumes remain unknown, while measured free usage costs zero', () => {
  assert.deepEqual(unitCosts({ totalSpend: 12, activeOrganizations: 3, enabledAdAccounts: 4, mcpSpend: 8,
    mcpRequests: 2000, providerSpend: 0, providerRequests: 10, reports: 0, reportSpend: 5 }), {
    perActiveOrganization: 4, perEnabledAdAccount: 3, perThousandMcpRequests: 4, perScheduledReport: null,
    perProviderRequest: 0, perStoredGiBMonth: null, perProcessedAsset: null,
  });
  assert.throws(() => unitCosts({ totalSpend: -1, activeOrganizations: 3 }));
});
