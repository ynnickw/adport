import { expect, it } from 'vitest';
import { operationHealth } from '@/lib/runtime/operation-health';

it.each([['refresh_token failed', 'refresh_failure'], ['HTTP 429', 'rate_limit'], ['Timed out', 'timeout'],
  ['403', 'permission'], ['HTTP 503', 'temporary']])('reports only bounded labels for %s', (message, outcome) => {
  const record = operationHealth('mcp', 'private-id', Date.now(), new Error(message + ' private-id'));
  expect(record).toMatchObject({ outcome, provider: 'shared' });
  expect(JSON.stringify(record)).not.toContain('private-id');
});

it('separates pool queue timeouts from failed provider requests', () => {
  expect(operationHealth('dashboard', 'google', Date.now(), { code: 'QUEUE_TIMEOUT' })).toMatchObject({ provider: 'google', outcome: 'pool_timeout' });
});
