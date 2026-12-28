import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { afterEach, expect, it, vi } from 'vitest';
import { env, resetEnvForTests } from '@/lib/env';

afterEach(() => { vi.unstubAllEnvs(); resetEnvForTests(); });

it('starts from the example file once the required values are filled in', () => {
  const example = parse(readFileSync(new URL('../.env.example', import.meta.url)));
  const secret = 'a'.repeat(44);
  for (const [name, value] of Object.entries({
    ...example, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: secret, SUPABASE_SECRET_KEY: secret,
    ADPORT_CLOUD_ENCRYPTION_KEY: secret, ADPORT_API_KEY_PEPPER: secret, ADPORT_MCP_OAUTH_SIGNING_KEY: secret,
  })) vi.stubEnv(name, value);
  resetEnvForTests();
  expect(env().STRIPE_SECRET_KEY).toBeUndefined();
  expect(env().ADPORT_PROVIDER_TEST_ORGANIZATION_IDS).toBe('');
});
