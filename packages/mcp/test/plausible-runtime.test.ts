import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CredentialStore } from '@adport/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assembleRuntime } from '../src/index.js';

let home: string;
beforeEach(async () => {
  home = mkdtempSync(path.join(os.tmpdir(), 'adport-plausible-runtime-'));
  vi.stubEnv('ADPORT_HOME', home); vi.stubEnv('ADPORT_DEMO', '');
  for (const name of ['PLAUSIBLE_API_KEY', 'PLAUSIBLE_URL', 'PLAUSIBLE_SITE_IDS']) vi.stubEnv(name, '');
  await new CredentialStore().set({ provider: 'meta', source: 'byo', data: { access_token: 'meta-test-token' } });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); rmSync(home, { recursive: true, force: true }); });

describe('runtime assembly with Plausible', () => {
  it('serves the shared analytics tools for a stored key and scopes reads to the requested site', async () => {
    await new CredentialStore().set({ provider: 'plausible', source: 'byo', data: { api_key: 'stored-key', url: 'https://plausible.io' } });
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ goals: [{ id: 7, goal_type: 'event', display_name: 'Signup', event_name: 'Signup', page_path: null, custom_props: {} }],
      meta: { after: null, before: null, limit: 100 } }));
    vi.stubGlobal('fetch', fetchMock);
    const runtime = await assembleRuntime();
    expect(runtime.ctx.providers.list().map(p => p.id)).toEqual(expect.arrayContaining(['meta', 'plausible']));
    expect(runtime.registry.list().some(t => t.name.startsWith('plausible_'))).toBe(false);
    expect(await runtime.registry.call('analytics_goals', { provider: 'plausible', account_id: 'example.com' }, runtime.ctx))
      .toMatchObject({ provider: 'plausible', goals: [{ id: '7', name: 'Signup' }] });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]![0]).toBe('https://plausible.io/api/v1/sites/goals?site_id=example.com&limit=100');
  });

  it.each(['http://plausible.internal', 'plausible.internal'])('skips Plausible and still loads other providers when PLAUSIBLE_URL is %s', async url => {
    vi.stubEnv('PLAUSIBLE_URL', url); vi.stubEnv('PLAUSIBLE_API_KEY', 'test-key');
    const runtime = await assembleRuntime();
    const providers = runtime.ctx.providers.list().map(p => p.id), names = runtime.registry.list().map(t => t.name);
    expect(providers).toContain('meta'); expect(providers).not.toContain('plausible');
    expect(names).toContain('meta_insights'); expect(names.some(name => name.startsWith('analytics_'))).toBe(false);
  });
});
