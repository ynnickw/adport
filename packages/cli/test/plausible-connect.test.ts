import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CredentialStore } from '@adport/core';
import { connectPlausible } from '../src/connect/plausible.js';

afterEach(() => vi.unstubAllEnvs());
describe('adport connect plausible', () => {
  it('imports the environment key, verifies it with one site listing and stores the normalized URL', async () => {
    vi.stubEnv('PLAUSIBLE_API_KEY', 'test-key'); vi.stubEnv('PLAUSIBLE_URL', 'https://stats.example.com/'); vi.stubEnv('PLAUSIBLE_SITE_IDS', '');
    const fetchImpl = vi.fn().mockResolvedValue(Response.json({ sites: [{ domain: 'example.com', timezone: 'UTC' }], meta: { after: null, before: null, limit: 100 } }));
    const set = vi.fn(), lines: string[] = [];
    await connectPlausible({ io: { out: line => lines.push(line), err: () => undefined }, fetchImpl: fetchImpl as typeof fetch, store: { set } as unknown as CredentialStore });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]![0]).toBe('https://stats.example.com/api/v1/sites?limit=100');
    expect(fetchImpl.mock.calls[0]![1].headers.authorization).toBe('Bearer test-key');
    expect(set).toHaveBeenCalledWith({ provider: 'plausible', source: 'byo', data: { url: 'https://stats.example.com', api_key: 'test-key' } });
    expect(lines.join('\n')).toContain('1 Plausible site(s)'); expect(lines.join('\n')).not.toContain('test-key');
  });
  it('stores configured site domains for instances without a Sites API', async () => {
    vi.stubEnv('PLAUSIBLE_API_KEY', 'test-key'); vi.stubEnv('PLAUSIBLE_URL', ''); vi.stubEnv('PLAUSIBLE_SITE_IDS', 'example.com, shop.example.com');
    const fetchImpl = vi.fn().mockResolvedValue(new Response('Not found', { status: 404 }));
    const set = vi.fn();
    await connectPlausible({ io: { out: () => undefined, err: () => undefined }, fetchImpl: fetchImpl as typeof fetch, store: { set } as unknown as CredentialStore });
    expect(set).toHaveBeenCalledWith({ provider: 'plausible', source: 'byo', data: { url: 'https://plausible.io', api_key: 'test-key', site_ids: 'example.com,shop.example.com' } });
  });
  it('stores nothing when the key is missing or rejected', async () => {
    const set = vi.fn(), io = { out: () => undefined, err: () => undefined };
    vi.stubEnv('PLAUSIBLE_API_KEY', ''); vi.stubEnv('PLAUSIBLE_URL', ''); vi.stubEnv('PLAUSIBLE_SITE_IDS', '');
    await expect(connectPlausible({ io, store: { set } as unknown as CredentialStore })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    vi.stubEnv('PLAUSIBLE_API_KEY', 'test-key');
    const fetchImpl = vi.fn().mockResolvedValue(Response.json({ error: 'Invalid API key.' }, { status: 401 }));
    await expect(connectPlausible({ io, fetchImpl: fetchImpl as typeof fetch, store: { set } as unknown as CredentialStore })).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    vi.stubEnv('PLAUSIBLE_URL', 'http://stats.example.com');
    await expect(connectPlausible({ io, store: { set } as unknown as CredentialStore })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(set).not.toHaveBeenCalled();
  });
});
