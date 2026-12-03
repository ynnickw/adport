import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, CredentialStore, DEFAULT_POLICY, PendingStore, PolicyEngine, createContext } from '@adport/core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { UnityClient } from '../src/client.js';
import { UnityProvider } from '../src/provider.js';
import { unityTools } from '../src/tools.js';
import { createUnityModule } from '../src/index.js';

// Request/response shapes verified 2026-12 against the official Unity references:
// - Advertiser Public API: https://docs.unity.com/en-us/oas-unified-platform-advertiser-public/1.0.0
// - Advertising Statistics API v2: https://docs.unity.com/en-us/oas-statistics/2.0.0
// Fixtures copy the documented response examples; IDs use the documented 24-hex pattern.
const ORG = '5772916123937';
const APP = '550e8400-e29b-41d4-a716-446655440000';
const CAMPAIGN = '50ed569d57fe1f324a15fbf7';
const OTHER = '50eeb7339e10c9d21c0225cb';
const credentials = { keyId: 'f1d6c3a2-key-id', secretKey: 'unity-test-secret', organizationId: ORG };
const BASIC = 'Basic ' + Buffer.from('f1d6c3a2-key-id:unity-test-secret').toString('base64');

const budget = { campaignLimitType: 'total', pacingType: 'THROTTLED', dailyLimitType: 'daily', total: '1000000000', daily: '100000000', countryGroupDailyLimits: [] };
const campaign = (id = CAMPAIGN, extra: Record<string, unknown> = {}) => ({
  id, applicationId: APP, name: 'Clash of Clans Campaign', billingType: 'cpi', postInstallWindow: 'D7', optimizationType: 'cpi',
  autoFilling: false, sdkEventNames: [], blocklistSources: [], allowlistSources: [], budgetPacingType: 'DISCOUNTED',
  forcePausedEnabled: false, forcePauseReason: null, apptopiaSourceCategoriesAllowlist: [], apptopiaSourceCategoriesBlocklist: [],
  sensorTowerSourceCategoriesAllowlist: [], sensorTowerSourceCategoriesBlocklist: [], allowlistCountrySubdivisions: [],
  isCreativeTesting: false, isNonCoppaOnly: false, paused: false, start: '2024-01-01T00:00:00.000Z', end: null, autoStart: 'ENABLED',
  isAutoEligible: true, createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-15T00:00:00.000Z', ...extra,
});
const application = {
  id: APP, name: 'My Game App', gameId: 12345, advertiserGameId: 500000007, platform: 'iOS', iconUrl: 'https://example.com/icon.png',
  projectId: '5a8591dd-4039-49df-9202-96385ba3eff8', storeId: 'com.example.app', store: 'AppleAppStore', campaignSetId: '6ad77a16585c739347886f54',
  testMode: 'forceAll', kidsSettings: false, coppa: false, mixedAudience: false, createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z',
};

type Reply = unknown | ((url: URL, init: RequestInit) => unknown);
type Route = { method?: string; path: string; reply: Reply; status?: number; headers?: Record<string, string> };
const ADV = `/ads/advertiser/public/v1/organizations/${ORG}/`;
const STATS = `/advertise/stats/v2/organizations/${ORG}/reports/acquisitions`;
function fixture(routes: Route[]) {
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const route = routes.find(r => url.pathname === r.path && (r.method ?? 'GET') === init.method);
    if (!route) throw new Error(`Unexpected request ${init.method} ${url.pathname}`);
    const reply = typeof route.reply === 'function' ? (route.reply as (u: URL, i: RequestInit) => unknown)(url, init) : route.reply;
    if (route.status === 204) return new Response(null, { status: 204 });
    return Response.json(reply, { status: route.status ?? 200, headers: route.headers });
  }) as unknown as typeof fetch;
  const provider = new UnityProvider(new UnityClient(credentials, fetchImpl));
  return { provider, calls };
}
const body = (call: { init: RequestInit }) => JSON.parse(String(call.init.body));
const guard = { forcePausedCreation: true };
const range = { start: '2026-11-01', end: '2026-11-07' };
const dirs: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

describe('Unity transport and accounts', () => {
  it('sends the service account key as HTTP Basic credentials without redirects', async () => {
    const { provider, calls } = fixture([{ path: ADV + 'applications', reply: [application] }]);
    expect(await provider.listApps(ORG)).toEqual({ items: [application] });
    expect(calls[0]!.url.href).toBe(`https://services.api.unity.com${ADV}applications`);
    expect(calls[0]!.init.headers).toMatchObject({ authorization: BASIC, accept: 'application/json' });
    expect(calls[0]!.init.redirect).toBe('error');
  });

  it('lists the key organization in USD/UTC without spending a rate-limited request', async () => {
    const { provider, calls } = fixture([]);
    expect(await provider.listAccounts()).toEqual([{ provider: 'unity', id: ORG, name: `Unity organization ${ORG}`, currency: 'USD', timezone: 'UTC' }]);
    expect(calls).toHaveLength(0);
    await expect(provider.listApps('999')).rejects.toThrow(/does not match the organization/);
    expect(() => new UnityClient({ ...credentials, organizationId: 'acme' })).toThrow(/Organization core ID/);
    expect(() => new UnityClient({ ...credentials, keyId: 'a:b' })).toThrow(/Key ID and Secret key/);
  });

  it('verifies access with one statistics probe and one advertiser read, treating 403 as a missing role', async () => {
    const { provider, calls } = fixture([
      { path: STATS, status: 204, reply: null },
      { path: ADV + 'applications', status: 403, reply: { title: 'Forbidden', status: 403, code: 53, detail: 'Invalid Credentials' } },
    ]);
    await expect(provider.verifyAccess(new Date('2026-12-03T10:00:00Z'))).resolves.toEqual({ reporting: true, campaignManagement: false });
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      start: '2026-12-02T00:00:00.000Z', end: '2026-12-03T00:00:00.000Z', scale: 'summary', metrics: 'spend', format: 'json',
    });
    const none = fixture([
      { path: STATS, status: 403, reply: { title: 'Forbidden', status: 403 } },
      { path: ADV + 'applications', status: 403, reply: { statusCode: 403, error: 'Forbidden', code: 'ORGANIZATION_NOT_MIGRATED', message: 'Organization 123 is not managed by the unified platform.' } },
    ]);
    await expect(none.provider.verifyAccess()).rejects.toThrow(/no reporting or campaign management role/);
    const unauthorized = fixture([{ path: STATS, status: 401, reply: { title: 'Unauthorized', status: 401, code: 51 } }]);
    await expect(unauthorized.provider.verifyAccess()).rejects.toThrow(/Key ID and Secret key/);
  });

  it('explains roles, migration and rate limits and redacts credentials', async () => {
    const leak = fixture([{ path: ADV + 'applications', status: 401, reply: { title: 'Unauthorized', status: 401, detail: `bad key f1d6c3a2-key-id with unity-test-secret ${BASIC.slice(6)}` } }]);
    const error = await leak.provider.listApps(ORG).then(() => new Error('expected failure'), (e: Error) => e);
    expect(error.message).toMatch(/unity: HTTP 401/);
    expect(error.message).not.toMatch(/unity-test-secret|f1d6c3a2-key-id/);
    expect(error.message).not.toContain(BASIC.slice(6));
    const migrated = fixture([{ path: ADV + 'applications', status: 403, reply: { statusCode: 403, error: 'Forbidden', code: 'ORGANIZATION_NOT_MIGRATED', message: 'Use the legacy Manage API.' } }]);
    await expect(migrated.provider.listApps(ORG)).rejects.toMatchObject({ message: expect.stringContaining('not on the Unity Ads unified platform'), details: { http_status: 403, provider_code: 'ORGANIZATION_NOT_MIGRATED' } });
    const role = fixture([{ path: STATS, status: 403, reply: { title: 'Forbidden', status: 403, code: 53 } }]);
    await expect(role.provider.report({ level: 'account', metrics: ['spend'], dateRange: range })).rejects.toThrow(/Advertise Stats API Viewer/);
    const limited = fixture([{ path: STATS, status: 429, reply: { title: 'Too Many Requests', status: 429, code: 50 }, headers: { 'retry-after': '30' } }]);
    await expect(limited.provider.report({ level: 'account', metrics: ['spend'], dateRange: range })).rejects.toThrow(/30 per 30 minutes.*retry after 30 s/i);
    const offline = new UnityProvider(new UnityClient(credentials, async () => { throw new TypeError('fetch failed'); }));
    await expect(offline.listApps(ORG)).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  });
});

describe('Unity campaigns', () => {
  it('pages the organization campaign list by offset with documented filters and budgets in micros', async () => {
    const pages = [
      { items: [campaign(CAMPAIGN, { budget })], meta: { total: 2, limit: 1, offset: 0 } },
      { items: [campaign(OTHER, { paused: true, forcePausedEnabled: true, forcePauseReason: 'installPostbackIssue', budget: { ...budget, campaignLimitType: 'unlimited', dailyLimitType: 'unlimited', total: '0', daily: '0' } })], meta: { total: 2, limit: 1, offset: 1 } },
    ];
    const { provider, calls } = fixture([{ path: ADV + 'campaigns', reply: () => pages.shift() }]);
    const result = await provider.listCampaigns(ORG, { applicationId: APP, status: 'active', limit: 5 });
    const filters = [['filter[appIds]', APP], ['filter[live]', 'true'], ['includeFields', 'budget']];
    // Requests one row past the limit so truncation is detectable.
    expect(calls.map(call => [...call.url.searchParams])).toEqual([[['limit', '6'], ['offset', '0'], ...filters], [['limit', '5'], ['offset', '1'], ...filters]]);
    expect(calls[0]!.url.search).toContain('filter%5BappIds%5D=');
    expect(result).toEqual({ currency: 'USD', items: [
      expect.objectContaining({ campaign_id: CAMPAIGN, status: 'active', application_id: APP, daily_limit_type: 'daily', daily_budget_micros: 100_000_000, campaign_limit_type: 'total', total_budget_micros: 1_000_000_000, force_paused: false }),
      expect.objectContaining({ campaign_id: OTHER, status: 'paused', daily_budget_micros: null, total_budget_micros: null, force_paused: true, force_pause_reason: 'installPostbackIssue' }),
    ] });
  });

  it('flags truncation and refuses inconsistent pagination', async () => {
    const { provider } = fixture([{ path: ADV + 'campaigns', reply: { items: [campaign(), campaign(OTHER)], meta: { total: 9, limit: 2, offset: 0 } } }]);
    await expect(provider.listCampaigns(ORG, { limit: 1, includeBudget: false })).resolves.toMatchObject({ items: [{ campaign_id: CAMPAIGN }], truncated: true });
    const overlap = fixture([{ path: ADV + 'campaigns', reply: (url: URL) => ({ items: [campaign()], meta: { total: 2, limit: 1, offset: Number(url.searchParams.get('offset')) } }) }]);
    await expect(overlap.provider.listCampaigns(ORG)).rejects.toThrow(/overlapping/);
    const malformed = fixture([{ path: ADV + 'campaigns', reply: { items: 'nope' } }]);
    await expect(malformed.provider.listCampaigns(ORG)).rejects.toThrow(/malformed/);
  });
});

describe('Unity reporting', () => {
  // Documented JSON example of GET .../reports/acquisitions?breakdowns=campaign,country&metrics=clicks,installs,spend&format=json.
  const docRows = [
    { timestamp: '2020-10-01', campaignId: CAMPAIGN, campaignName: 'Campaign #5', country: 'AU', clicks: 71, installs: 30, spend: 45 },
    { timestamp: '2020-10-01', campaignId: OTHER, campaignName: 'Campaign #6', country: 'AT', clicks: 39, installs: 19, spend: 28.5 },
  ];

  it('requests one summary report over the inclusive UTC range and normalizes installs and CPI', async () => {
    const rows = [
      { ...docRows[0], starts: 1000, views: 800 },
      { ...docRows[1], starts: 500, views: 400 },
      { ...docRows[1], country: 'AU', starts: '100', clicks: '10', installs: '0', spend: '0' },
      { campaignId: 'ffffffffffffffffffffffff', campaignName: 'No installs', starts: 50, clicks: 2, installs: 0, spend: 3.5 },
    ];
    const { provider, calls } = fixture([{ path: STATS, reply: { data: rows } }]);
    const report = await provider.report({ level: 'campaign', metrics: ['spend', 'impressions', 'clicks', 'conversions', 'cpa', 'ctr', 'roas'], dateRange: range });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.headers).toMatchObject({ authorization: BASIC });
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      start: '2026-11-01T00:00:00.000Z', end: '2026-11-08T00:00:00.000Z', scale: 'summary',
      metrics: 'starts,views,clicks,installs,spend', breakdowns: 'campaign', format: 'json',
    });
    expect(report.rows).toEqual([
      { provider: 'unity', accountId: ORG, currency: 'USD', entity: { level: 'campaign', id: CAMPAIGN, name: 'Campaign #5' },
        metrics: { spend: 45, impressions: 1000, clicks: 71, conversions: 30, cpa: 1.5, ctr: 7.1 } },
      { provider: 'unity', accountId: ORG, currency: 'USD', entity: { level: 'campaign', id: OTHER, name: 'Campaign #6' },
        metrics: { spend: 28.5, impressions: 600, clicks: 49, conversions: 19, cpa: 1.5, ctr: 49 / 600 * 100 } },
      // Spend without installs keeps CPI absent rather than zero.
      { provider: 'unity', accountId: ORG, currency: 'USD', entity: { level: 'campaign', id: 'ffffffffffffffffffffffff', name: 'No installs' },
        metrics: { spend: 3.5, impressions: 50, clicks: 2, conversions: 0, ctr: 4 } },
    ]);
  });

  it('returns a zero account row for 204, creative-pack ad rows, and refuses ad groups', async () => {
    const empty = fixture([{ path: STATS, status: 204, reply: null }]);
    await expect(empty.provider.report({ level: 'account', metrics: ['spend', 'conversions', 'cpa'], dateRange: range })).resolves.toEqual({ rows: [
      { provider: 'unity', accountId: ORG, currency: 'USD', entity: { level: 'account', id: ORG, name: `Unity organization ${ORG}` }, metrics: { spend: 0, conversions: 0 } },
    ] });
    expect(empty.calls[0]!.url.searchParams.has('breakdowns')).toBe(false);
    await expect(fixture([{ path: STATS, status: 204, reply: null }]).provider.report({ level: 'campaign', metrics: ['spend'], dateRange: range })).resolves.toEqual({ rows: [] });

    const ads = fixture([{ path: STATS, reply: { data: [
      { campaignId: CAMPAIGN, campaignName: 'Campaign #5', creativePackId: '5fbfb6da37106d5ea98d82a7', creativePackName: 'Video pack', starts: 10, clicks: 1, installs: 1, spend: 2 },
      { campaignId: OTHER, campaignName: 'Campaign #6', creativePackId: '5fbfb6da37106d5ea98d82a7', creativePackName: 'Video pack', starts: 20, clicks: 2, installs: 0, spend: 1 },
    ] } }]);
    const report = await ads.provider.report({ level: 'ad', metrics: ['spend', 'cpa'], dateRange: range, limit: 1 });
    expect(ads.calls[0]!.url.searchParams.get('breakdowns')).toBe('campaign,creativePack');
    expect(report).toEqual({ truncated: true, rows: [{ provider: 'unity', accountId: ORG, currency: 'USD',
      entity: { level: 'ad', id: `${CAMPAIGN}/5fbfb6da37106d5ea98d82a7`, name: 'Video pack · Campaign #5', campaignId: CAMPAIGN }, metrics: { spend: 2, cpa: 2 } }] });

    await expect(ads.provider.report({ level: 'ad_group', metrics: ['spend'], dateRange: range })).rejects.toThrow(/no ad groups/);
    await expect(ads.provider.report({ accountIds: ['1'], level: 'account', metrics: ['spend'], dateRange: range })).rejects.toThrow(/does not match/);
    const broken = fixture([{ path: STATS, reply: { data: [{ campaignName: 'missing id', spend: 1 }] } }]);
    await expect(broken.provider.report({ level: 'campaign', metrics: ['spend'], dateRange: range })).rejects.toThrow(/without campaign id/);
  });

  it('serves the native report with comma-joined filters, definitions and null CPI without installs', async () => {
    const { provider, calls } = fixture([{ path: STATS, reply: { data: [
      { timestamp: '2024-01-15', appId: '30ed569d57fe1f324a15fbe7', appName: 'App #1', unityAppId: APP, starts: 2894, installs: 40, spend: 62.5 },
      { timestamp: '2024-01-15', appId: '30ed569d57fe1f324a15fbe8', appName: 'App #2', unityAppId: '', starts: 1258, installs: 0, spend: 23.95 },
    ] } }]);
    const runtime = await createContext({ providerModules: [{ provider, tools: unityTools(provider) }] });
    const result = await runtime.registry.call('unity_report', {
      account_id: ORG, start_date: '2024-01-15', end_date: '2024-01-15', breakdowns: ['app'], scale: 'day',
      campaign_ids: [CAMPAIGN, OTHER], countries: ['US', 'CA'], platforms: ['ios'],
    }, runtime.ctx);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      start: '2024-01-15T00:00:00.000Z', end: '2024-01-16T00:00:00.000Z', scale: 'day', metrics: 'starts,views,clicks,installs,spend',
      breakdowns: 'app', campaignIds: `${CAMPAIGN},${OTHER}`, countries: 'US,CA', platforms: 'ios', format: 'json',
    });
    expect(result).toMatchObject({
      account_id: ORG, currency: 'USD', date_range: { start: '2024-01-15', end: '2024-01-15', timezone: 'UTC' },
      definitions: { installs: expect.stringContaining('attributed by Unity Ads'), currency: expect.stringContaining('US dollars') },
      rows: [
        { timestamp: '2024-01-15', app_id: '30ed569d57fe1f324a15fbe7', app_name: 'App #1', unity_app_id: APP, starts: 2894, views: null, clicks: null, installs: 40, spend: 62.5, cpi: 1.5625 },
        { app_name: 'App #2', installs: 0, spend: 23.95, cpi: null },
      ],
    });
    await expect(runtime.registry.call('unity_report', { account_id: ORG, start_date: '2024-01-16', end_date: '2024-01-15' }, runtime.ctx)).rejects.toThrow();
  });
});

describe('Unity guarded writes', () => {
  const campaignPath = `${ADV}applications/${APP}/campaigns/${CAMPAIGN}`;
  const status = (payload: Record<string, unknown>) => ({ provider: 'unity', accountId: ORG, tool: 'unity_set_campaign_status', kind: 'update' as const, payload });
  const budgetOp = (payload: Record<string, unknown>) => ({ provider: 'unity', accountId: ORG, tool: 'unity_set_budget', kind: 'update' as const, payload });

  it('previews a pause from the current campaign without mutating, then PATCHes paused and checks the receipt', async () => {
    const { provider, calls } = fixture([
      { path: campaignPath, reply: campaign() },
      { method: 'PATCH', path: campaignPath, reply: (_url: URL, init: RequestInit) => ({ id: CAMPAIGN, name: 'Clash of Clans Campaign', paused: JSON.parse(String(init.body)).paused, autoStart: 'ENABLED' }) },
    ]);
    const op = status({ campaign_id: CAMPAIGN, application_id: APP, status: 'paused' });
    await expect(provider.previewWrite(op, guard)).resolves.toMatchObject({
      summary: 'Pause Unity campaign "Clash of Clans Campaign"', serverValidated: false, budgetDeltas: [],
      fieldChanges: [{ field: 'status', before: 'active', after: 'paused' }],
    });
    expect(calls.map(call => call.init.method)).toEqual(['GET']);
    expect(calls[0]!.url.search).toBe('');
    await expect(provider.applyWrite(op, guard)).resolves.toEqual({ applied: true, resourceIds: [CAMPAIGN] });
    const patch = calls.find(call => call.init.method === 'PATCH')!;
    expect(patch.url.href).toBe(`https://services.api.unity.com${campaignPath}`);
    expect(body(patch)).toEqual({ paused: true });
    expect(patch.init.headers).toMatchObject({ authorization: BASIC, 'content-type': 'application/json' });

    const stale = fixture([{ path: campaignPath, reply: campaign() }, { method: 'PATCH', path: campaignPath, reply: { id: CAMPAIGN, paused: false } }]);
    await expect(stale.provider.applyWrite(op, guard)).rejects.toThrow(/receipt mismatch/);
  });

  it('finds the application from the organization list and warns when activating a force-paused campaign', async () => {
    const forced = campaign(CAMPAIGN, { paused: true, forcePausedEnabled: true, forcePauseReason: 'installPostbackIssue' });
    const { provider, calls } = fixture([
      { path: ADV + 'campaigns', reply: (url: URL) => url.searchParams.get('offset') === '0'
        ? { items: [campaign(OTHER)], meta: { total: 2, limit: 1, offset: 0 } } : { items: [forced], meta: { total: 2, limit: 1, offset: 1 } } },
      { path: campaignPath, reply: forced },
    ]);
    const preview = await provider.previewWrite(status({ campaign_id: CAMPAIGN, status: 'active' }), guard);
    expect(preview).toMatchObject({ summary: 'Activate Unity campaign "Clash of Clans Campaign"', fieldChanges: [{ before: 'paused', after: 'active' }],
      notes: [expect.stringContaining('installPostbackIssue')] });
    expect(calls.map(call => call.url.pathname)).toEqual([ADV + 'campaigns', ADV + 'campaigns', campaignPath]);
    const missing = fixture([{ path: ADV + 'campaigns', reply: { items: [], meta: { total: 0, limit: 100, offset: 0 } } }]);
    await expect(missing.provider.previewWrite(status({ campaign_id: CAMPAIGN, status: 'paused' }), guard)).rejects.toThrow(/was not found/);
    const mismatched = fixture([{ path: campaignPath, reply: campaign(OTHER) }]);
    await expect(mismatched.provider.previewWrite(status({ campaign_id: CAMPAIGN, application_id: APP, status: 'paused' }), guard)).rejects.toThrow(/does not match/);
  });

  it('previews a daily budget change in micros from the campaign budget and PATCHes budget-cap with a microdollar string', async () => {
    const { provider, calls } = fixture([
      { path: campaignPath, reply: campaign(CAMPAIGN, { budget }) },
      { method: 'PATCH', path: campaignPath + '/budget-cap', reply: (_url: URL, init: RequestInit) => ({ id: CAMPAIGN, campaignLimitType: 'total', dailyLimitType: 'daily', total: '1000000000', daily: JSON.parse(String(init.body)).daily, countryGroupDailyLimits: [] }) },
    ]);
    const op = budgetOp({ campaign_id: CAMPAIGN, application_id: APP, daily_budget_micros: 120_000_000 });
    const preview = await provider.previewWrite(op, guard);
    expect(preview).toMatchObject({
      summary: 'Change Unity campaign "Clash of Clans Campaign" daily budget', serverValidated: false, coercions: [],
      changes: [`~ ${CAMPAIGN} daily budget: $100 → $120 (USD)`],
      fieldChanges: [{ field: 'daily_budget_micros', before: '100000000', after: '120000000' }],
      budgetDeltas: [{ target: `campaign ${CAMPAIGN} daily budget`, currency: 'USD', fromMicros: 100_000_000, toMicros: 120_000_000 }],
    });
    expect(calls.map(call => [call.init.method, call.url.searchParams.getAll('includeFields')])).toEqual([['GET', ['budget']]]);
    await provider.applyWrite(op, guard);
    const patch = calls.find(call => call.init.method === 'PATCH')!;
    expect(patch.url.pathname).toBe(campaignPath + '/budget-cap');
    expect(body(patch)).toEqual({ daily: '120000000' });
  });

  it('refuses country daily budgets, reports an unlimited daily budget as unset, and requires whole cents', async () => {
    const country = fixture([{ path: campaignPath, reply: campaign(CAMPAIGN, { budget: { ...budget, dailyLimitType: 'countryDaily', daily: '0' } }) }]);
    await expect(country.provider.previewWrite(budgetOp({ campaign_id: CAMPAIGN, application_id: APP, daily_budget_micros: 50_000_000 }), guard)).rejects.toThrow(/per-country daily budgets/);
    const unlimited = fixture([{ path: campaignPath, reply: campaign(CAMPAIGN, { budget: { ...budget, dailyLimitType: 'unlimited', daily: '0' } }) }]);
    const preview = await unlimited.provider.previewWrite(budgetOp({ campaign_id: CAMPAIGN, application_id: APP, daily_budget_micros: 50_000_000 }), guard);
    expect(preview.budgetDeltas).toEqual([{ target: `campaign ${CAMPAIGN} daily budget`, currency: 'USD', toMicros: 50_000_000 }]);
    expect(preview.notes).toContain('The campaign has no campaign-level daily limit now; this sets one.');
    const noBudget = fixture([{ path: campaignPath, reply: campaign() }]);
    await expect(noBudget.provider.previewWrite(budgetOp({ campaign_id: CAMPAIGN, application_id: APP, daily_budget_micros: 50_000_000 }), guard)).rejects.toThrow(/Budgets role/);
    await expect(unlimited.provider.previewWrite(budgetOp({ campaign_id: CAMPAIGN, application_id: APP, daily_budget_micros: 50_000_001 }), guard)).rejects.toThrow();
    await expect(unlimited.provider.previewWrite({ ...budgetOp({ campaign_id: CAMPAIGN, daily_budget_micros: 50_000_000 }), accountId: '1' }, guard)).rejects.toThrow(/does not match/);
    expect([...country.calls, ...unlimited.calls, ...noBudget.calls].every(call => call.init.method === 'GET')).toBe(true);
  });

  it('routes writes through the two-step policy gate and rejects budget jumps over the cap', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'adport-unity-')); dirs.push(dir);
    const { provider, calls } = fixture([
      { path: campaignPath, reply: campaign(CAMPAIGN, { budget }) },
      { method: 'PATCH', path: campaignPath, reply: { id: CAMPAIGN, paused: true } },
    ]);
    const runtime = await createContext({ providerModules: [{ provider, tools: unityTools(provider) }], engine: new PolicyEngine(DEFAULT_POLICY, new PendingStore(dir), new AuditLog(dir)) });
    const args = { account_id: ORG, campaign_id: CAMPAIGN, application_id: APP, status: 'paused' };
    const pending = await runtime.registry.call('unity_set_campaign_status', args, runtime.ctx) as { status: string; pending_operation_id: string };
    expect(pending.status).toBe('pending_validation');
    expect(calls.some(call => call.init.method === 'PATCH')).toBe(false);
    await expect(runtime.registry.call('unity_set_campaign_status', { ...args, pending_operation_id: pending.pending_operation_id }, runtime.ctx)).resolves.toMatchObject({ status: 'applied' });
    expect(calls.filter(call => call.init.method === 'PATCH')).toHaveLength(1);
    await expect(runtime.registry.call('unity_set_budget', { account_id: ORG, campaign_id: CAMPAIGN, application_id: APP, daily_budget_micros: 200_000_000 }, runtime.ctx))
      .rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
  });

  it('declares the shared pause action and loads only with complete credentials', async () => {
    const { provider } = fixture([]);
    expect(provider.standardActions().pauseCampaign!(ORG, CAMPAIGN)).toEqual({ tool: 'unity_set_campaign_status', input: { account_id: ORG, campaign_id: CAMPAIGN, status: 'paused' } });
    const dir = await mkdtemp(path.join(tmpdir(), 'adport-unity-store-')); dirs.push(dir);
    const store = new CredentialStore(dir);
    vi.stubEnv('UNITY_KEY_ID', 'key'); vi.stubEnv('UNITY_SECRET_KEY', ''); vi.stubEnv('UNITY_ORGANIZATION_ID', ORG);
    expect(await createUnityModule(store)).toBeUndefined();
    vi.stubEnv('UNITY_SECRET_KEY', 'secret');
    const module = await createUnityModule(store);
    expect(module?.provider.id).toBe('unity');
    const names = module!.tools.map(tool => tool.name);
    expect(names).toEqual(['unity_list_apps', 'unity_list_campaigns', 'unity_report', 'unity_set_campaign_status', 'unity_set_budget']);
    expect(module!.tools.filter(tool => tool.annotations.readOnly).map(tool => tool.name)).toEqual(names.slice(0, 3));
    for (const tool of module!.tools.filter(t => !t.annotations?.readOnly)) expect(tool.input.shape.pending_operation_id).toBeDefined();
    vi.stubEnv('UNITY_KEY_ID', '');
    await store.set({ provider: 'unity', source: 'byo', data: { key_id: 'k', secret_key: 's', organization_id: ORG } });
    expect((await createUnityModule(store))?.provider.id).toBe('unity');
  });
});
