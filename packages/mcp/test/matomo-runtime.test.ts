import { CredentialStore } from '@adport/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTempHome } from '../../core/test/fixtures/temp-home.js';
import { assembleRuntime } from '../src/index.js';

beforeEach(async () => {
  useTempHome();
  vi.stubEnv('ADPORT_DEMO', '');
  await new CredentialStore().set({ provider: 'meta', source: 'byo', data: { access_token: 'meta-test-token' } });
});

describe('runtime assembly with unusable Matomo credentials', () => {
  it('skips Matomo and still loads other providers when MATOMO_URL is http://matomo.internal', async () => {
    vi.stubEnv('MATOMO_URL', 'http://matomo.internal'); vi.stubEnv('MATOMO_TOKEN_AUTH', 'test-token');
    const runtime = await assembleRuntime();
    const providers = runtime.ctx.providers.list().map(p => p.id), names = runtime.registry.list().map(t => t.name);
    expect(providers).toContain('meta'); expect(providers).not.toContain('matomo');
    expect(names).toContain('meta_insights'); expect(names.some(name => name.startsWith('analytics_') || name.startsWith('matomo_'))).toBe(false);
  });
});
