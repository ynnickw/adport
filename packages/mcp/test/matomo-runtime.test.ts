import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CredentialStore } from '@adport/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assembleRuntime } from '../src/index.js';

let home: string;
beforeEach(async () => {
  home = mkdtempSync(path.join(os.tmpdir(), 'adport-matomo-runtime-'));
  vi.stubEnv('ADPORT_HOME', home); vi.stubEnv('ADPORT_DEMO', '');
  await new CredentialStore().set({ provider: 'meta', source: 'byo', data: { access_token: 'meta-test-token' } });
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

describe('runtime assembly with unusable Matomo credentials', () => {
  it('skips Matomo and still loads other providers when MATOMO_URL is http://matomo.internal', async () => {
    vi.stubEnv('MATOMO_URL', 'http://matomo.internal'); vi.stubEnv('MATOMO_TOKEN_AUTH', 'test-token');
    const runtime = await assembleRuntime();
    const providers = runtime.ctx.providers.list().map(p => p.id), names = runtime.registry.list().map(t => t.name);
    expect(providers).toContain('meta'); expect(providers).not.toContain('matomo');
    expect(names).toContain('meta_insights'); expect(names.some(name => name.startsWith('analytics_') || name.startsWith('matomo_'))).toBe(false);
  });
});
