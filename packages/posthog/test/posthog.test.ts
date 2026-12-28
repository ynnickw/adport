import { afterEach, describe, expect, it, vi } from 'vitest';
import { createContext, type CredentialStore } from '@adport/core';
import { PostHogClient, PostHogProvider, createPostHogModule, normalizePostHogHost, posthogCredentialsFromData, posthogGoalId, resolvePostHogCredentials } from '../src/index.js';

// Wire shapes verified 2026-12 against the PostHog API docs and the published OpenAPI schema:
// https://posthog.com/docs/api (hosts, Bearer personal API keys, rate limits, 403 auth errors)
// https://posthog.com/docs/api/scopes (project:read, action:read, event_definition:read, query:read)
// https://us.posthog.com/api/schema/ (ProjectBackwardCompat, actions {count, results}, event_definitions {count, next, previous, results})
// All values below are synthetic.
type Call = [string, { method: string; headers: Record<string, string>; body?: string; redirect: string }];
const project = (id: number, extra: Record<string, unknown> = {}) => ({
  id, project_id: id, uuid: '0190f0f0-0000-7000-8000-00000000000' + id, organization: '0190f0f0-0000-7000-8000-0000000000aa',
  name: 'Brand ' + id, timezone: 'Europe/Berlin', base_currency: 'EUR',
  revenue_analytics_config: { base_currency: 'EUR', events: [], filter_test_accounts: false },
  marketing_analytics_config: { conversion_goals: [], attribution_window_days: 90, attribution_mode: 'last_touch' }, ...extra,
});
function setup(routes: Record<string, unknown>, credentials: { host?: string; projectIds?: string[] } = {}) {
  const fetchMock = vi.fn(async (url: string) => {
    const { pathname, search } = new URL(url);
    const key = Object.keys(routes).find(route => route === pathname + search) ?? Object.keys(routes).find(route => route === pathname);
    if (!key) return Response.json({ type: 'invalid_request', code: 'not_found', detail: 'Not found.' }, { status: 404 });
    const value = routes[key];
    return value instanceof Response ? value : Response.json(value);
  });
  const client = new PostHogClient({ host: credentials.host ?? 'eu', personalApiKey: 'phx_test', projectIds: credentials.projectIds ?? ['2'] }, fetchMock as typeof fetch);
  return { fetchMock, calls: () => fetchMock.mock.calls as unknown as Call[], provider: new PostHogProvider(client) };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('PostHog client', () => {
  it.each([
    ['us', 'https://us.posthog.com'], ['EU', 'https://eu.posthog.com'], ['https://eu.i.posthog.com', 'https://eu.posthog.com'],
    ['https://us.posthog.com/', 'https://us.posthog.com'], ['https://app.posthog.com', 'https://us.posthog.com'],
    ['https://example.com/posthog/', 'https://example.com/posthog'],
  ])('normalizes host %j', (input, expected) => expect(normalizePostHogHost(input)).toBe(expected));
  it.each(['http://posthog.example.com', 'https://user:pw@posthog.example.com', 'https://posthog.example.com/?x=1', 'https://de.posthog.com', 'posthog.example.com', ''])('rejects host %j', input => {
    expect(() => normalizePostHogHost(input)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it('routes eu Cloud reads to the private API host with a bearer key', async () => {
    const { provider, calls } = setup({ '/api/projects/2/': project(2) }, { host: 'eu' });
    expect(await provider.listAccounts()).toEqual([{ provider: 'posthog', id: '2', name: 'Brand 2', currency: 'EUR', timezone: 'Europe/Berlin' }]);
    const [url, init] = calls()[0]!;
    expect(url).toBe('https://eu.posthog.com/api/projects/2/');
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { authorization: 'Bearer phx_test', accept: 'application/json' } });
  });

  it('never reads an unselected project, even with the same numeric ID on another connection', async () => {
    const { provider, fetchMock } = setup({ '/api/projects/3/': project(3) });
    await expect(provider.listGoals('3')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(provider.acquisitionReport({ account_id: '3', start_date: '2026-11-01', end_date: '2026-11-01', landing_page: false, limit: 50 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(provider.listGoals('2 OR 1=1')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(fetchMock).not.toHaveBeenCalled();
    const other = setup({ '/api/projects/3/': project(3) }, { host: 'us', projectIds: ['3'] });
    expect((await other.provider.listAccounts()).map(a => a.id)).toEqual(['3']);
    expect(other.calls().map(([url]) => url)).toEqual(['https://us.posthog.com/api/projects/3/']);
    expect(() => new PostHogClient({ host: 'eu', personalApiKey: 'phx_test', projectIds: [] })).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it.each([[404, 'not_found', /no project 5 /], [403, 'permission_denied', /denied access to project 5:/]])('keeps the other projects when one answers HTTP %s, and fails when none is readable', async (status, code, message) => {
    const refused = () => Response.json({ type: 'invalid_request', code, detail: 'Refused.' }, { status });
    const { provider } = setup({ '/api/projects/2/': project(2), '/api/projects/5/': refused() }, { projectIds: ['2', '5'] });
    expect(await provider.listAccounts()).toEqual([
      { provider: 'posthog', id: '2', name: 'Brand 2', currency: 'EUR', timezone: 'Europe/Berlin' },
      { provider: 'posthog', id: '5', name: '(details unavailable)', status: 'UNKNOWN' },
    ]);
    await expect(setup({ '/api/projects/5/': refused() }, { projectIds: ['5'] }).provider.listAccounts()).rejects.toMatchObject({ message: expect.stringMatching(message) });
    const limited = setup({ '/api/projects/2/': project(2), '/api/projects/5/': Response.json({ code: 'throttled' }, { status: 429 }) }, { projectIds: ['2', '5'] });
    await expect(limited.provider.listAccounts()).rejects.toMatchObject({ details: { reason: 'rate_limited' } });
  });

  it('rejects settings returned for a different project', async () => {
    const { provider } = setup({ '/api/projects/2/': project(9) });
    await expect(provider.listAccounts()).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  });

  it.each([
    [Response.json({ type: 'authentication_error', code: 'authentication_failed', detail: 'Invalid personal API key phx_test.' }, { status: 401 }), 'NOT_CONNECTED'],
    [Response.json({ type: 'authentication_error', code: 'not_authenticated', detail: 'Authentication credentials were not provided.' }, { status: 403 }), 'NOT_CONNECTED'],
    [Response.json({ type: 'authentication_error', code: 'permission_denied', detail: 'API key missing required scope query:read' }, { status: 403 }), 'PROVIDER_ERROR'],
    [Response.json({ type: 'throttled_error', code: 'api_queries_budget_exceeded', detail: 'Budget phx_test' }, { status: 429 }), 'PROVIDER_ERROR'],
    [new Response('<html>Sign in phx_test</html>', { status: 200 }), 'PROVIDER_ERROR'],
    [new Response('bad gateway', { status: 502 }), 'PROVIDER_ERROR'],
  ])('classifies failures without echoing the body or key (%#)', async (response, code) => {
    const { provider } = setup({ '/api/projects/2/': response });
    const error = await provider.listAccounts().then(() => undefined, (e: unknown) => e as Error);
    expect(error).toMatchObject({ code }); expect(JSON.stringify(error) + String(error)).not.toMatch(/phx_test|Sign in|gateway|query:read/);
  });

  it('wraps network failures and rejects every mutation', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    const provider = new PostHogProvider(new PostHogClient({ host: 'us', personalApiKey: 'phx_test', projectIds: ['2'] }, fetchMock as typeof fetch));
    await expect(provider.listAccounts()).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    fetchMock.mockResolvedValue({ ok: true, status: 200, text: vi.fn().mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError')) });
    await expect(provider.listAccounts()).rejects.toMatchObject({ code: 'PROVIDER_ERROR', message: expect.stringMatching(/could not be reached/) });
    const op = { provider: 'posthog', accountId: '2', tool: 'made_up_write', kind: 'update' as const, payload: {} };
    await expect(provider.previewWrite(op)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    await expect(provider.applyWrite(op)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    await expect(provider.report({} as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('PostHog goals', () => {
  const routes = {
    '/api/projects/2/': project(2, { marketing_analytics_config: { conversion_goals: [
      { kind: 'ActionsNode', id: 11, name: 'Signed up', conversion_goal_id: 'g1', conversion_goal_name: 'Signup', math: 'total', schema_map: {} },
      { kind: 'EventsNode', event: 'trial_started', conversion_goal_id: 'g2', conversion_goal_name: 'Trial', schema_map: {} },
      { kind: 'EventsNode', event: 'purchase', conversion_goal_id: 'g3', conversion_goal_name: 'Big purchase', properties: [{ key: 'value', operator: 'gt', value: 100, type: 'event' }] },
      { kind: 'DataWarehouseNode', id: 'stripe_charges', conversion_goal_id: 'g4', conversion_goal_name: 'Stripe' },
      { kind: 'ActionsNode', id: 99, conversion_goal_id: 'g5', conversion_goal_name: 'Deleted action' },
    ] } }),
    '/api/projects/2/actions/': { count: 3, results: [
      { id: 11, name: 'Signed up', deleted: false, steps: [{ event: 'user_signed_up' }] },
      { id: 12, name: null, deleted: false, steps: [{ event: '$pageview', url: '/thanks', url_matching: 'contains' }] },
      { id: 13, name: 'Old', deleted: true, steps: [] },
    ] },
    '/api/projects/2/event_definitions/?event_type=event_custom&exclude_hidden=true&limit=500': { count: 3, previous: null,
      next: 'https://eu.posthog.com/api/projects/2/event_definitions/?event_type=event_custom&exclude_hidden=true&limit=500&offset=500',
      results: [{ id: '0190f0f0-0000-7000-8000-000000000101', name: 'trial_started' }, { id: '0190f0f0-0000-7000-8000-000000000102', name: "it's purchased" }] },
    '/api/projects/2/event_definitions/?event_type=event_custom&exclude_hidden=true&limit=500&offset=500': { count: 3, previous: null, next: null,
      results: [{ id: '0190f0f0-0000-7000-8000-000000000103', name: '$autocapture' }] },
  };

  it('lists saved goals first, then live Actions and custom events with stable IDs and a per-event counting rule', async () => {
    const { provider, calls } = setup(routes);
    expect(await provider.listGoals('2')).toEqual([
      { id: 'action:11', name: 'Signup', counting_method: 'per_event' },
      { id: 'event:trial_started', name: 'Trial', counting_method: 'per_event' },
      { id: 'action:12', name: 'Action 12', counting_method: 'per_event' },
      { id: "event:it's purchased", name: "it's purchased", counting_method: 'per_event' },
    ]);
    expect(calls().map(([url]) => url)).toEqual([
      'https://eu.posthog.com/api/projects/2/', 'https://eu.posthog.com/api/projects/2/actions/',
      'https://eu.posthog.com/api/projects/2/event_definitions/?event_type=event_custom&exclude_hidden=true&limit=500',
      'https://eu.posthog.com/api/projects/2/event_definitions/?event_type=event_custom&exclude_hidden=true&limit=500&offset=500',
    ]);
  });

  it('skips event names that cannot form a goal ID, in saved goals and in event definitions', async () => {
    const { provider } = setup({ ...routes,
      '/api/projects/2/': project(2, { marketing_analytics_config: { conversion_goals: [{ kind: 'EventsNode', event: 'saved\nname' }, { kind: 'EventsNode', event: 'trial_started' }] } }),
      '/api/projects/2/actions/': { count: 0, results: [] },
      '/api/projects/2/event_definitions/?event_type=event_custom&exclude_hidden=true&limit=500': { count: 2, next: null, results: [{ name: 'bad\nname' }, { name: 'x'.repeat(401) }, { name: 'purchase' }] },
    });
    expect((await provider.listAccounts()).map(account => account.id)).toEqual(['2']);
    expect((await provider.listGoals('2')).map(goal => goal.id)).toEqual(['event:trial_started', 'event:purchase']);
  });

  it('refuses pagination links to another project or resource', async () => {
    const { provider } = setup({ ...routes, '/api/projects/2/event_definitions/?event_type=event_custom&exclude_hidden=true&limit=500': {
      count: 2, next: 'https://eu.posthog.com/api/projects/3/event_definitions/?offset=500', results: [] } });
    await expect(provider.listGoals('2')).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  });

  it('parses goal IDs strictly', () => {
    for (const bad of ['11', 'action:0', 'action:1.5', 'event:', 'cohort:1', 'event:a\nb']) expect(() => posthogGoalId(bad)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });
});

describe('PostHog credentials', () => {
  it('requires a host, key and project, loads the store before the environment and skips unusable values', async () => {
    expect(posthogCredentialsFromData({ host: 'eu', personal_api_key: 'phx_stored', project_id: '2, 5,2' })).toEqual({ host: 'https://eu.posthog.com', personalApiKey: 'phx_stored', projectIds: ['2', '5'] });
    expect(posthogCredentialsFromData({ host: 'eu', personal_api_key: 'phx_stored' })).toBeUndefined();
    vi.stubEnv('POSTHOG_HOST', 'us'); vi.stubEnv('POSTHOG_PERSONAL_API_KEY', 'phx_env'); vi.stubEnv('POSTHOG_PROJECT_ID', '7');
    const empty = { get: vi.fn().mockResolvedValue(undefined) } as unknown as CredentialStore;
    expect(await resolvePostHogCredentials(empty)).toEqual({ host: 'https://us.posthog.com', personalApiKey: 'phx_env', projectIds: ['7'] });
    const stored = { get: vi.fn().mockResolvedValue({ provider: 'posthog', source: 'byo', data: { host: 'eu', personal_api_key: 'phx_stored', project_id: '2' } }) } as unknown as CredentialStore;
    expect(await resolvePostHogCredentials(stored)).toMatchObject({ host: 'https://eu.posthog.com', projectIds: ['2'] });
    const module = await createPostHogModule(empty);
    const runtime = await createContext({ providerModules: [module!] });
    expect(runtime.registry.list().filter(t => t.namespace === 'analytics').map(t => t.name).sort()).toEqual(['analytics_acquisition_report', 'analytics_goals']);
    expect(runtime.registry.list().some(t => t.name.startsWith('posthog_'))).toBe(false);
    vi.stubEnv('POSTHOG_HOST', 'http://posthog.internal');
    await expect(createPostHogModule(empty)).resolves.toBeUndefined();
  });
});
