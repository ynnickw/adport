import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CredentialStore } from '@adport/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assembleRuntime } from '../src/index.js';

let home: string;
beforeEach(async () => {
  home = mkdtempSync(path.join(os.tmpdir(), 'adport-posthog-runtime-'));
  vi.stubEnv('ADPORT_HOME', home); vi.stubEnv('ADPORT_DEMO', '');
  for (const key of ['POSTHOG_HOST', 'POSTHOG_PERSONAL_API_KEY', 'POSTHOG_PROJECT_ID', 'MATOMO_URL', 'MATOMO_TOKEN_AUTH']) vi.stubEnv(key, '');
  await new CredentialStore().set({ provider: 'meta', source: 'byo', data: { access_token: 'meta-test-token' } });
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

describe('runtime assembly with PostHog', () => {
  it('loads a stored project-scoped key as a website analytics source without PostHog-specific tools', async () => {
    await new CredentialStore().set({ provider: 'posthog', source: 'byo', data: { host: 'eu', personal_api_key: 'phx_test', project_id: '2' } });
    const runtime = await assembleRuntime();
    const names = runtime.registry.list().map(t => t.name);
    expect(runtime.ctx.providers.list().map(p => p.id)).toEqual(expect.arrayContaining(['meta', 'posthog']));
    expect(names).toEqual(expect.arrayContaining(['analytics_goals', 'analytics_acquisition_report']));
    expect(names.some(name => name.startsWith('posthog_'))).toBe(false);
    expect(runtime.registry.get('analytics_goals').input.safeParse({ provider: 'posthog', account_id: '2' }).success).toBe(true);
  });

  it.each([
    { host: 'http://posthog.internal', personal_api_key: 'phx_test', project_id: '2' },
    { host: 'eu', personal_api_key: 'phx_test', project_id: '' },
  ])('skips unusable PostHog credentials and still loads other providers (%#)', async data => {
    await new CredentialStore().set({ provider: 'posthog', source: 'byo', data });
    const runtime = await assembleRuntime();
    expect(runtime.ctx.providers.list().map(p => p.id)).toContain('meta');
    expect(runtime.ctx.providers.list().some(p => p.id === 'posthog')).toBe(false);
  });
});
