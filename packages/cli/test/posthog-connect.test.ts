import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CredentialStore } from '@adport/core';
import { connectPostHog } from '../src/connect/posthog.js';

afterEach(() => vi.unstubAllEnvs());
describe('adport connect posthog', () => {
  it('imports the environment, reads only the selected project and stores the normalized host', async () => {
    vi.stubEnv('POSTHOG_HOST', 'https://eu.i.posthog.com'); vi.stubEnv('POSTHOG_PERSONAL_API_KEY', 'phx_test'); vi.stubEnv('POSTHOG_PROJECT_ID', '2');
    const fetchImpl = vi.fn().mockResolvedValue(Response.json({ id: 2, project_id: 2, name: 'Brand', timezone: 'Europe/Berlin', base_currency: 'EUR' }));
    const set = vi.fn(), lines: string[] = [];
    await connectPostHog({ io: { out: line => lines.push(line), err: () => undefined }, fetchImpl: fetchImpl as typeof fetch, store: { set } as unknown as CredentialStore });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]![0]).toBe('https://eu.posthog.com/api/projects/2/');
    expect(set).toHaveBeenCalledWith({ provider: 'posthog', source: 'byo', data: { host: 'https://eu.posthog.com', personal_api_key: 'phx_test', project_id: '2' } });
    expect(lines.join('\n')).toContain('1 PostHog project(s)'); expect(lines.join('\n')).not.toContain('phx_test');
  });
  it('stores nothing when the environment is incomplete or the key is rejected', async () => {
    const set = vi.fn(), io = { out: () => undefined, err: () => undefined };
    vi.stubEnv('POSTHOG_HOST', 'us'); vi.stubEnv('POSTHOG_PERSONAL_API_KEY', 'phx_test'); vi.stubEnv('POSTHOG_PROJECT_ID', '');
    await expect(connectPostHog({ io, store: { set } as unknown as CredentialStore })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    vi.stubEnv('POSTHOG_PROJECT_ID', '2');
    const fetchImpl = vi.fn().mockResolvedValue(Response.json({ type: 'authentication_error', code: 'authentication_failed', detail: 'Invalid key.' }, { status: 401 }));
    await expect(connectPostHog({ io, fetchImpl: fetchImpl as typeof fetch, store: { set } as unknown as CredentialStore })).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    vi.stubEnv('POSTHOG_PROJECT_ID', '2,5');
    const oneMissing = vi.fn(async (url: string) => url.endsWith('/2/') ? Response.json({ id: 2, name: 'Brand' }) : Response.json({ code: 'not_found' }, { status: 404 }));
    await expect(connectPostHog({ io, fetchImpl: oneMissing as typeof fetch, store: { set } as unknown as CredentialStore })).rejects.toThrow(/no project 5/);
    vi.stubEnv('POSTHOG_HOST', 'http://posthog.internal');
    await expect(connectPostHog({ io, store: { set } as unknown as CredentialStore })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(set).not.toHaveBeenCalled();
  });
});
