import { afterEach, describe, expect, it, vi } from 'vitest';
import { createContext, gscReportSchema, gscTools, nextPageArguments, providerFailure } from '@adport/core';
import { AnalyticsClient, Ga4Provider, SearchConsoleProvider } from '../src/index.js';

// Wire shapes checked against official GA Data/Admin v1beta and Search Console v3 docs, 2026-11-06.
// developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runReport
// developers.google.com/webmaster-tools/v1/searchanalytics/query
const credentials = { clientId: 'client', clientSecret: 'secret', refreshToken: 'refresh' };
function setup(...results: unknown[]) {
  const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ access_token: 'access', expires_in: 3600 }));
  for (const result of results) fetchMock.mockResolvedValueOnce(result instanceof Response ? result : Response.json(result));
  return { fetchMock, client: new AnalyticsClient(credentials, fetchMock as typeof fetch) };
}
afterEach(() => vi.restoreAllMocks());
describe('read-only analytics providers', () => {
  it('discovers GA4 properties, follows account pages and caches the OAuth token', async () => {
    const { client, fetchMock } = setup({ accountSummaries: [{ displayName: 'Company', propertySummaries: [{ property: 'properties/123', displayName: 'Website' }] }], nextPageToken: 'next' }, { accountSummaries: [] });
    expect(await new Ga4Provider(client).listAccounts()).toEqual([{ provider: 'ga4', id: '123', name: 'Website / Company' }]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://oauth2.googleapis.com/token'); expect(init.redirect).toBe('error');
    expect(new URLSearchParams(init.body as URLSearchParams).get('refresh_token')).toBe('refresh');
    expect(fetchMock.mock.calls[1]![0]).toBe('https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200');
    expect(fetchMock.mock.calls[2]![0]).toContain('pageToken=next');
    expect(fetchMock.mock.calls[1]![1].headers).toMatchObject({ authorization: 'Bearer access' });
  });
  it.each([[400, 'NOT_CONNECTED', 'authorization'], [503, 'PROVIDER_ERROR', 'temporary']] as const)('tells a refused sign-in (%s) from an outage', async (status, code, failure) => {
    const fetchMock = vi.fn(async () => Response.json({ error: status === 400 ? 'invalid_grant' : 'fixture' }, { status }));
    const error = await new Ga4Provider(new AnalyticsClient(credentials, fetchMock as typeof fetch)).listAccounts().catch(error => error);
    expect(error).toMatchObject({ code });
    expect(providerFailure(error)).toBe(failure);
  });
  it('rejects repeated GA4 account pagination tokens', async () => {
    const { client } = setup({ nextPageToken: 'same' }, { nextPageToken: 'same' });
    await expect(new Ga4Provider(client).listAccounts()).rejects.toThrow(/repeated/);
  });
  it('discovers verified Search Console domain and URL-prefix properties only', async () => {
    const { client } = setup({ siteEntry: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }, { siteUrl: 'https://example.com/blog/', permissionLevel: 'siteRestrictedUser' }, { siteUrl: 'https://unverified.test/', permissionLevel: 'siteUnverifiedUser' }] });
    expect((await new SearchConsoleProvider(client).listAccounts()).map(a => a.id)).toEqual(['sc-domain:example.com', 'https://example.com/blog/']);
  });
  it('encodes the selected site as one path segment and preserves CTR/position units', async () => {
    const { client, fetchMock } = setup({ rows: [{ keys: ['example query'], clicks: 2, impressions: 10, ctr: 0.2, position: 3.5 }], responseAggregationType: 'byProperty' });
    const input = gscReportSchema.parse({ account_id: 'https://example.com/blog/', start_date: '2026-11-01', end_date: '2026-11-05', dimensions: ['query'], filters: [{ dimension: 'country', expression: 'DEU' }], limit: 1 });
    const result = await new SearchConsoleProvider(client).searchAnalytics(input);
    expect(fetchMock.mock.calls[1]![0]).toBe('https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fexample.com%2Fblog%2F/searchAnalytics/query');
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1].body))).toEqual({ startDate: '2026-11-01', endDate: '2026-11-05', dimensions: ['query'], type: 'web', dimensionFilterGroups: [{ groupType: 'and', filters: [{ dimension: 'country', operator: 'equals', expression: 'DEU' }] }], aggregationType: 'auto', dataState: 'all', rowLimit: 1, startRow: 0 });
    expect(result.rows[0]).toEqual({ dimensions: { query: 'example query' }, metrics: { clicks: 2, impressions: 10, ctr: 0.2, position: 3.5 } });
    expect(result.date_range.timezone).toBe('America/Los_Angeles'); expect(result.next_start_row).toBe(1);
    const tool = gscTools(new SearchConsoleProvider(client)).find(t => t.name === 'gsc_search_analytics')!;
    expect(nextPageArguments(tool, input, result)).toMatchObject({ account_id: input.account_id, start_row: 1, dimensions: ['query'] });
  });
  // "Search Analytics: query" in the Search Console API reference, read 2026-12-28.
  it.each([
    [['date'], '2026-12-27', { first_incomplete_date: '2026-12-26' }, 'days from 2026-12-26'],
    [['date'], '2026-12-27', undefined, undefined],
    [['query'], '2026-12-27', undefined, 'newest days'],
    [['query'], '2026-12-10', undefined, undefined],
  ] as const)('says which days Google still counts for %s until %s', async (dimensions, end_date, metadata, note) => {
    vi.useFakeTimers({ now: new Date('2026-12-28T12:00:00Z'), toFake: ['Date'] });
    const { client } = setup({ rows: [], ...(metadata ? { metadata } : {}) });
    const result = await new SearchConsoleProvider(client).searchAnalytics(gscReportSchema.parse({ account_id: 'sc-domain:example.com', start_date: '2026-12-01', end_date, dimensions }));
    vi.useRealTimers();
    expect(result.first_incomplete_date).toBe(metadata?.first_incomplete_date);
    expect(result.notes.slice(1)).toEqual(note ? [expect.stringContaining(note)] : []);
  });
  it('sends inspection to Google and rejects URLs outside the selected property before any request', async () => {
    const { client, fetchMock } = setup({ inspectionResult: { indexStatusResult: { verdict: 'PASS' } } });
    const provider = new SearchConsoleProvider(client), runtime = await createContext({ providerModules: [{ provider, tools: gscTools(provider) }] });
    await expect(runtime.registry.call('gsc_inspect_url', { account_id: 'sc-domain:example.com', inspection_url: 'https://example.com.attacker.test/' }, runtime.ctx)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(fetchMock).not.toHaveBeenCalled();
    await runtime.registry.call('gsc_inspect_url', { account_id: 'sc-domain:example.com', inspection_url: 'https://blog.example.com/article' }, runtime.ctx);
    expect(fetchMock.mock.calls[1]![0]).toBe('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect');
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1].body))).toEqual({ siteUrl: 'sc-domain:example.com', inspectionUrl: 'https://blog.example.com/article', languageCode: 'en-US' });
    expect(runtime.registry.list().filter(t => t.namespace === 'gsc').every(t => t.annotations.readOnly)).toBe(true);
  });
  it.each([401, 403, 429])('preserves upstream recovery status without leaking response data or retrying (%s)', async status => {
    const { client, fetchMock } = setup(Response.json({ error: { message: 'private property and user@example.com' } }, { status }));
    try { await new Ga4Provider(client).acquisitionAnalytics.listGoals('123'); throw Error('Expected rejection'); }
    catch (error) { expect(String(error)).not.toContain('user@example.com'); expect((error as { code: string }).code).toBe(status === 401 ? 'NOT_CONNECTED' : 'PROVIDER_ERROR'); }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it.each([
    [403, 'quotaExceeded', /quota is used up/, 'rate_limit'], [429, undefined, /quota is used up/, 'rate_limit'],
    [503, 'backendError', /temporarily unavailable/, 'temporary'], [403, 'insufficientPermissions', /Check API enablement/, 'permission'],
  ])('explains HTTP %s with reason %s', async (status, reason, message, kind) => {
    const { client } = setup(Response.json({ error: { errors: [{ reason }] } }, { status }));
    const error = await new SearchConsoleProvider(client).listAccounts().catch((e: unknown) => e as Error);
    expect(error).toMatchObject({ code: 'PROVIDER_ERROR', message: expect.stringMatching(message) });
    expect(providerFailure(error)).toBe(kind);
  });
  it.each([
    [Response.json({ error: 'invalid_grant' }, { status: 400 }), 'NOT_CONNECTED', /revoked. Connect Google Analytics again/],
    [new Response('busy', { status: 503 }), 'PROVIDER_ERROR', /\(HTTP 503\). Try again later/],
    [Response.json({ error: 'invalid_client' }, { status: 401 }), 'PROVIDER_ERROR', /HTTP 401.*client secret/],
  ])('asks to reconnect only when Google revoked the grant (%#)', async (answer, code, message) => {
    const fetchMock = vi.fn().mockResolvedValueOnce(answer);
    await expect(new Ga4Provider(new AnalyticsClient(credentials, fetchMock as typeof fetch)).listAccounts()).rejects.toMatchObject({ code, message: expect.stringMatching(message) });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('reports an answer that breaks off instead of an empty list or report', async () => {
    const { client, fetchMock } = setup(new Response('{"siteEntry":[{"si'), new Response('{"accountSumm'));
    const message = expect.stringMatching(/^Google .* did not answer/);
    await expect(new SearchConsoleProvider(client).listAccounts()).rejects.toMatchObject({ code: 'PROVIDER_ERROR', message });
    await expect(new Ga4Provider(client).listAccounts()).rejects.toMatchObject({ code: 'PROVIDER_ERROR', message });
    fetchMock.mockRejectedValueOnce(new DOMException('The operation timed out.', 'TimeoutError'));
    await expect(new Ga4Provider(client).listAccounts()).rejects.toMatchObject({ code: 'PROVIDER_ERROR', message });
    fetchMock.mockResolvedValueOnce(Response.json({}));
    expect(await new SearchConsoleProvider(client).listAccounts()).toEqual([]);
  });
  it('rejects undocumented endpoints and every mutation through the provider interface', async () => {
    const { client, fetchMock } = setup();
    await expect(client.request('admin', 'properties/123', {})).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(client.request('search', 'sites/https%3A%2F%2Fevil.test/sitemaps', {})).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(client.request('data', '../properties/123:runReport', {})).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const op = { provider: 'ga4', accountId: '123', tool: 'made_up_write', kind: 'update' as const, payload: {} };
    for (const provider of [new Ga4Provider(client), new SearchConsoleProvider(client)]) {
      await expect(provider.previewWrite(op)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
      await expect(provider.applyWrite(op)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
