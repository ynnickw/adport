import { afterEach, expect, it, vi } from 'vitest';
import { isLocalAdportTestDatabase } from './local-adport-database';

afterEach(() => vi.unstubAllEnvs());

const url = (host: string, port: number) => new URL(`postgresql://postgres:fixture@${host}:${port}/postgres`);

it('preserves the explicit legacy port allowlist for manually opted-in local tests', () => {
  vi.stubEnv('ADPORT_CI_INTEGRATION', undefined);
  vi.stubEnv('ADPORT_RUN_DATABASE_TESTS', '1');
  for (const port of [55322, 56322, 58322]) expect(isLocalAdportTestDatabase(url('127.0.0.1', port))).toBe(true);
  expect(isLocalAdportTestDatabase(url('localhost', 18322))).toBe(false);
  expect(isLocalAdportTestDatabase(url('127.0.0.1', 54322))).toBe(false);
});

it('allows the new fixed disposable ports only with both integration opt-ins and a loopback host', () => {
  vi.stubEnv('ADPORT_CI_INTEGRATION', '1');
  vi.stubEnv('ADPORT_RUN_DATABASE_TESTS', undefined);
  expect(isLocalAdportTestDatabase(url('127.0.0.1', 18322))).toBe(false);
  vi.stubEnv('ADPORT_RUN_DATABASE_TESTS', '1');
  for (const port of [18322, 16322]) expect(isLocalAdportTestDatabase(url('127.0.0.1', port))).toBe(true);
  expect(isLocalAdportTestDatabase(url('example.com', 18322))).toBe(false);
  expect(isLocalAdportTestDatabase(url('localhost', 18323))).toBe(false);
});
