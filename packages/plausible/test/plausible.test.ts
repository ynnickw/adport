import { afterEach, describe, expect, it, vi } from 'vitest';
import { CredentialStore } from '@adport/core';
import { PlausibleClient, PlausibleProvider, createPlausibleModule, normalizePlausibleUrl, plausibleCredentialsFromData, resolvePlausibleCredentials } from '../src/index.js';

// Wire shapes verified 2026-12 against https://plausible.io/docs/sites-api (GET /api/v1/sites and
// /api/v1/sites/goals with before/after/limit cursor pagination; read endpoints accept a Stats API key)
// and https://plausible.io/docs/stats-api (Bearer key, POST /api/v2/query). Error statuses follow the
// public API plug: 401 invalid key or site, 402 plan without Stats API, 429 rate limit. Values are synthetic.
function setup(...responses: Array<unknown>) {
  const fetchMock = vi.fn();
  for (const r of responses) fetchMock.mockResolvedValueOnce(r instanceof Response ? r : Response.json(r));
  const client = new PlausibleClient({ apiKey: 'test-key' }, fetchMock as typeof fetch);
  return { fetchMock, provider: new PlausibleProvider(client) };
}
const meta = (after: string | null = null) => ({ after, before: null, limit: 100 });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('Plausible sites and goals', () => {
  it('lists every site with a bearer key and follows the after cursor', async () => {
    const { fetchMock, provider } = setup(
      { sites: [{ domain: 'example.com', timezone: 'Europe/Berlin' }], meta: meta('cursor-1') },
      { sites: [{ domain: 'shop.example.org', timezone: 'UTC' }], meta: meta() },
    );
    expect(await provider.listAccounts()).toEqual([
      { provider: 'plausible', id: 'example.com', name: 'example.com', timezone: 'Europe/Berlin' },
      { provider: 'plausible', id: 'shop.example.org', name: 'shop.example.org', timezone: 'UTC' },
    ]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://plausible.io/api/v1/sites?limit=100');
    expect(fetchMock.mock.calls[1]![0]).toBe('https://plausible.io/api/v1/sites?limit=100&after=cursor-1');
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { authorization: 'Bearer test-key', accept: 'application/json' } });
    expect(init.body).toBeUndefined(); expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(fetchMock.mock.calls.map(([u]) => u).join()).not.toContain('test-key');
  });

  it('falls back to configured domains when the instance has no Sites API', async () => {
    const ce = vi.fn().mockResolvedValue(new Response('Not found', { status: 404 }));
    const configured = new PlausibleProvider(new PlausibleClient({ apiKey: 'k', url: 'https://stats.example.net/', siteIds: ['example.com'] }, ce as typeof fetch));
    expect(await configured.listAccounts()).toEqual([{ provider: 'plausible', id: 'example.com', name: 'example.com' }]);
    expect(ce.mock.calls[0]![0]).toBe('https://stats.example.net/api/v1/sites?limit=100');
    const unconfigured = new PlausibleProvider(new PlausibleClient({ apiKey: 'k' }, ce as typeof fetch));
    await expect(unconfigured.listAccounts()).rejects.toMatchObject({ code: 'PROVIDER_ERROR', message: expect.stringContaining('PLAUSIBLE_SITE_IDS') });
  });

  it('lists pageview and custom-event goals for the requested site only', async () => {
    const { fetchMock, provider } = setup(
      { goals: [{ id: 11, goal_type: 'event', display_name: 'Signup', event_name: 'Signup', page_path: null, custom_props: {} }], meta: meta('g1') },
      { goals: [{ id: 12, goal_type: 'page', display_name: 'Visit /thanks', event_name: null, page_path: '/thanks', custom_props: {} }], meta: meta() },
    );
    expect(await provider.listGoals('example.com')).toEqual([
      { id: '11', name: 'Signup', counting_method: 'every_matching_event' },
      { id: '12', name: 'Visit /thanks', counting_method: 'every_matching_pageview' },
    ]);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://plausible.io/api/v1/sites/goals?site_id=example.com&limit=100');
    expect(fetchMock.mock.calls[1]![0]).toBe('https://plausible.io/api/v1/sites/goals?site_id=example.com&limit=100&after=g1');
  });

  it('discovers recorded goals by name when the goals listing is unavailable', async () => {
    const { fetchMock, provider } = setup(new Response('', { status: 404 }), { results: [{ dimensions: ['Signup'], metrics: [4] }], meta: {} });
    expect(await provider.listGoals('example.com')).toEqual([{ id: 'Signup', name: 'Signup', counting_method: 'every_completion' }]);
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({ site_id: 'example.com', metrics: ['events'], date_range: 'all', dimensions: ['event:goal'], pagination: { limit: 10000, offset: 0 } });
  });

  it('rejects invalid site IDs before any request and malformed goals after', async () => {
    const { fetchMock, provider } = setup({ goals: [{ id: 'x', display_name: 'Bad' }], meta: meta() });
    for (const id of ['', ' ', 'example.com?x=1', '/path', 'a b']) await expect(provider.listGoals(id)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(provider.listGoals('example.com')).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  });

  it.each([
    [401, 'NOT_CONNECTED', 'auth'], [402, 'PROVIDER_ERROR', 'plan'], [429, 'PROVIDER_ERROR', 'rate_limited'], [500, 'PROVIDER_ERROR', undefined],
  ])('classifies HTTP %i without echoing the key', async (status, code, reason) => {
    const { provider } = setup(Response.json({ error: 'Invalid API key or site ID.' }, { status }));
    const error = await provider.listAccounts().catch(e => e);
    expect(error).toMatchObject({ code }); if (reason) expect(error.details).toMatchObject({ reason });
    expect(JSON.stringify(error)).not.toContain('test-key');
  });

  it('reports network failures and non-JSON bodies as provider errors', async () => {
    const down = new PlausibleProvider(new PlausibleClient({ apiKey: 'k' }, vi.fn().mockRejectedValue(new Error('redirect')) as typeof fetch));
    await expect(down.listAccounts()).rejects.toMatchObject({ code: 'PROVIDER_ERROR', message: expect.stringContaining('PLAUSIBLE_URL') });
    const { provider } = setup(new Response('<html>login</html>', { status: 200 }));
    await expect(provider.listAccounts()).rejects.toMatchObject({ code: 'PROVIDER_ERROR', message: expect.stringContaining('non-JSON') });
  });
});

describe('Plausible credentials', () => {
  it.each([
    [undefined, 'https://plausible.io'], ['', 'https://plausible.io'], ['https://plausible.io/', 'https://plausible.io'],
    [' https://stats.example.com/plausible// ', 'https://stats.example.com/plausible'], ['https://stats.example.com:8443', 'https://stats.example.com:8443'],
  ])('normalizes %j', (input, expected) => expect(normalizePlausibleUrl(input)).toBe(expected));
  it.each(['http://stats.example.com', 'https://u:p@stats.example.com', 'https://stats.example.com/?x', 'https://stats.example.com#x', 'stats.example.com'])('rejects %j', input => {
    expect(() => normalizePlausibleUrl(input)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it('loads stored credentials before the environment and skips unusable records', async () => {
    expect(plausibleCredentialsFromData({ api_key: ' stored ', site_ids: 'a.com, b.com,a.com' })).toEqual({ apiKey: 'stored', url: 'https://plausible.io', siteIds: ['a.com', 'b.com'] });
    expect(plausibleCredentialsFromData({ url: 'https://stats.example.com' })).toBeUndefined();
    vi.stubEnv('PLAUSIBLE_API_KEY', 'env-key'); vi.stubEnv('PLAUSIBLE_URL', 'https://stats.example.com');
    const stored = { get: vi.fn().mockResolvedValue({ data: { api_key: 'stored' } }) } as unknown as CredentialStore;
    expect(await resolvePlausibleCredentials(stored)).toEqual({ apiKey: 'stored', url: 'https://plausible.io' });
    const unusable = { get: vi.fn().mockResolvedValue({ data: { api_key: 'stored', url: 'http://internal' } }) } as unknown as CredentialStore;
    expect(await resolvePlausibleCredentials(unusable)).toEqual({ apiKey: 'env-key', url: 'https://stats.example.com' });
    vi.stubEnv('PLAUSIBLE_URL', 'http://internal');
    expect(await createPlausibleModule(unusable)).toBeUndefined();
  });

  it('exposes only the shared analytics capability and refuses writes', async () => {
    const { provider } = setup();
    expect(provider.acquisitionAnalytics).toBe(provider);
    await expect(provider.previewWrite({} as never)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    await expect(provider.report({} as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
