import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CredentialStore } from '@adport/core';
import { connectUnity } from '../src/connect/unity.js';

afterEach(() => vi.unstubAllEnvs());
describe('adport connect unity', () => {
  it('imports the environment key, probes reporting and campaign access once each and stores the key', async () => {
    vi.stubEnv('UNITY_KEY_ID', 'key-id'); vi.stubEnv('UNITY_SECRET_KEY', 'test-secret'); vi.stubEnv('UNITY_ORGANIZATION_ID', '5772916123937');
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ title: 'Forbidden', status: 403, code: 53 }, { status: 403 }));
    const set = vi.fn(), lines: string[] = [];
    await connectUnity({ io: { out: line => lines.push(line), err: () => undefined }, fetchImpl: fetchImpl as typeof fetch, store: { set } as unknown as CredentialStore });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[0]![0])).toMatch(/^https:\/\/services\.api\.unity\.com\/advertise\/stats\/v2\/organizations\/5772916123937\/reports\/acquisitions\?/);
    expect(String(fetchImpl.mock.calls[1]![0])).toBe('https://services.api.unity.com/ads/advertiser/public/v1/organizations/5772916123937/applications');
    expect(set).toHaveBeenCalledWith({ provider: 'unity', source: 'byo', data: { key_id: 'key-id', secret_key: 'test-secret', organization_id: '5772916123937' } });
    const output = lines.join('\n');
    expect(output).toContain('Reporting (Advertise Stats API Viewer): available');
    expect(output).toContain('Campaign management (Advertise API roles): missing role');
    expect(output).not.toContain('test-secret');
  });
  it('stores nothing when the environment is incomplete or the key is rejected', async () => {
    const set = vi.fn(), io = { out: () => undefined, err: () => undefined };
    vi.stubEnv('UNITY_KEY_ID', 'key-id'); vi.stubEnv('UNITY_SECRET_KEY', 'test-secret'); vi.stubEnv('UNITY_ORGANIZATION_ID', '');
    await expect(connectUnity({ io, store: { set } as unknown as CredentialStore })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    vi.stubEnv('UNITY_ORGANIZATION_ID', '5772916123937');
    const fetchImpl = vi.fn().mockResolvedValue(Response.json({ title: 'Unauthorized', status: 401, code: 51 }, { status: 401 }));
    await expect(connectUnity({ io, fetchImpl: fetchImpl as typeof fetch, store: { set } as unknown as CredentialStore })).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(set).not.toHaveBeenCalled();
  });
});
