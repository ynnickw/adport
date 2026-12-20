import test from 'node:test';
import assert from 'node:assert/strict';
import { retention } from './retention.mjs';

test('uses distinct UTC dates and scopes recovery without revealing IDs', () => {
  const row = (timestamp, category, event = 'tool_completed', extra = {}) => ({
    timestamp: '2026-11-' + timestamp + 'Z', distinct_id: 'private-user', event: 'adport_' + event,
    properties: { project_key: 'private-project', organization_key: 'private-org', environment: 'production', surface: 'mcp', category, has_rows: true, ...extra },
  });
  const result = retention([
    row('12T10:09', 'report'), row('12T10:01', 'report', 'tool_failed'),
    row('12T10:04', 'report', 'tool_completed', { has_rows: false }),
    row('13T11:15', 'report'), row('13T11:16', 'write_preview'), row('13T11:17', 'write_apply'),
    row('13T12:00', 'audit', 'tool_completed', { environment: 'staging' }),
    row('12T09:00', '', 'agent_connected'),
  ], Date.parse('2026-11-21'));
  assert.equal(result.usersWithReport, 1);
  assert.equal(result.repeatUsersByCategory.report, 1);
  assert.equal(result.projectsWithSubsequentApply, 1);
  assert.equal(result.sameCategoryRecoveryWithin30Minutes, 1);
  assert.equal(result.connectedProjectsInactiveSevenDays, 1);
  assert.deepEqual(result.weeklyActiveOrganizations, { '2026-11-09': 1 });
  assert.ok(!JSON.stringify(result).includes('private'));
});
