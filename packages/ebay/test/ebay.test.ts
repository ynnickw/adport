import { gzipSync } from 'node:zlib';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createContext, CredentialStore } from '@adport/core';
import { EbayClient, EBAY_CONSENT_SCOPES, EBAY_SCOPES, buildEbayAuthUrl, exchangeEbayCode, getEbayUserId, requestEbayApplicationToken } from '../src/client.js';
import { EbayProvider } from '../src/provider.js';
import { ebayTools } from '../src/tools.js';
import { createEbayModule, resolveEbayConnection } from '../src/index.js';
import { localTimestamp, parseCampaignReport, reportWindow } from '../src/report.js';

// Synthetic fixtures shaped after eBay's official contracts, verified 2026-12 against
// https://developer.ebay.com/api-docs/static/oauth-auth-code-grant-request.html (token responses),
// https://developer.ebay.com/api-docs/master/sell/marketing/openapi/3/sell_marketing_v1_oas3.json (Campaign, Ad,
// paged collections, ReportTask), https://developer.ebay.com/api-docs/master/sell/account/openapi/3/sell_account_v1_oas3.json
// (SellerEligibilityMultiProgramResponse), https://developer.ebay.com/api-docs/sell/static/marketing/pl-reports.html and
// https://developer.ebay.com/api-docs/master/commerce/identity/openapi/3/commerce_identity_v1_oas3.json (getUser on apiz hosts).
const SCOPE = EBAY_SCOPES.join(' ');
const general = {
  campaignId: '10001', campaignName: 'General rules', campaignStatus: 'RUNNING', marketplaceId: 'EBAY_US',
  fundingStrategy: { fundingModel: 'COST_PER_SALE', bidPercentage: '5.0', adRateStrategy: 'FIXED' },
  campaignCriterion: { autoSelectFutureInventory: true, criterionType: 'INVENTORY_PARTITION', selectionRules: [] },
  campaignTargetingType: 'MANUAL', channels: ['ON_SITE'], startDate: '2026-01-01T00:00:00Z',
};
const priority = {
  campaignId: '20002', campaignName: 'Priority search', campaignStatus: 'PAUSED', marketplaceId: 'EBAY_US',
  fundingStrategy: { fundingModel: 'COST_PER_CLICK', biddingStrategy: 'FIXED' },
  budget: { daily: { amount: { currency: 'USD', value: '50.00' }, budgetStatus: 'NORMAL' } },
  campaignTargetingType: 'MANUAL', channels: ['ON_SITE'], startDate: '2026-01-01T00:00:00Z',
};
const german = { ...general, campaignId: '30003', campaignName: 'DE general', marketplaceId: 'EBAY_DE' };
const eligible = { advertisingEligibility: [{ programType: 'PROMOTED_LISTINGS_STANDARD', status: 'ELIGIBLE' }, { programType: 'PROMOTED_LISTINGS_ADVANCED', status: 'ELIGIBLE' }] };
const ineligible = { advertisingEligibility: [{ programType: 'PROMOTED_LISTINGS_STANDARD', status: 'INELIGIBLE', reason: 'NOT_ENOUGH_ACTIVITY' }, { programType: 'PROMOTED_LISTINGS_ADVANCED', status: 'INELIGIBLE', reason: 'RESTRICTED' }] };
const tokenReply = { access_token: 'v^1.1#access', expires_in: 7200, token_type: 'User Access Token' };

type Reply = { status?: number; json?: unknown; body?: Uint8Array<ArrayBuffer> | string | null; headers?: Record<string, string> };
type Route = { method?: string; path: string | RegExp; reply: Reply | ((url: URL, init: RequestInit) => Reply) };
function fixture(routes: Route[], options: { environment?: 'production' | 'sandbox'; marketplaces?: string[] } = {}) {
  state.mutated = false;
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (init.method === 'POST' && /\/ad_campaign\/.+\//.test(url.pathname)) state.mutated = true;
    const all: Route[] = [...routes, { method: 'POST', path: '/identity/v1/oauth2/token', reply: { json: tokenReply } }];
    const route = all.find(r => (r.method ?? 'GET') === init.method && (typeof r.path === 'string' ? url.pathname === r.path : r.path.test(url.pathname)));
    if (!route) throw new Error(`Unexpected request ${init.method} ${url.pathname}`);
    const reply = typeof route.reply === 'function' ? route.reply(url, init) : route.reply;
    if (reply.json !== undefined) return Response.json(reply.json, { status: reply.status ?? 200, headers: reply.headers });
    return new Response(reply.body ?? null, { status: reply.status ?? 204, headers: reply.headers });
  }) as unknown as typeof fetch;
  const client = new EbayClient({ clientId: 'App-ID-123', clientSecret: 'SBX-cert-secret', refreshToken: 'v^1.1#refresh-secret', environment: options.environment }, fetchImpl, async () => {});
  const provider = new EbayProvider(client, options.marketplaces ?? ['EBAY_US', 'EBAY_DE']);
  const api = (method: string) => calls.filter(call => call.init.method === method && !call.url.pathname.startsWith('/identity/'));
  return { provider, calls, api };
}
const campaignsRoute = (campaigns: object[]): Route => ({ path: '/sell/marketing/v1/ad_campaign', reply: { json: { campaigns, total: campaigns.length, limit: 500, offset: 0, href: 'https://api.ebay.com/sell/marketing/v1/ad_campaign?limit=500&offset=0' } } });
/** Serves `after` once a marketing mutation reached the fixture, so receipts reflect the applied change. */
const state = { mutated: false };
const campaignRoute = (campaign: Record<string, unknown> & { campaignId: string }, after?: object): Route => ({
  path: `/sell/marketing/v1/ad_campaign/${campaign.campaignId}`, reply: () => ({ json: state.mutated && after ? { ...campaign, ...after } : campaign }),
});
const headers = (call: { init: RequestInit }) => call.init.headers as Record<string, string>;
const json = (call: { init: RequestInit }) => JSON.parse(String(call.init.body));
const form = (call: { init: RequestInit }) => Object.fromEntries(call.init.body as URLSearchParams);
const guard = { forcePausedCreation: true };
const dirs: string[] = [];
afterEach(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) await rm(dir, { recursive: true }); });

describe('eBay seller OAuth', () => {
  it('builds the consent URL with the RuName and space-separated scopes on the production and sandbox hosts', () => {
    const url = new URL(buildEbayAuthUrl({ clientId: 'App-ID-123', ruName: 'Seller-App-PRD-runame', state: 'csrf-state' }));
    expect(url.origin + url.pathname).toBe('https://auth.ebay.com/oauth2/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: 'App-ID-123', redirect_uri: 'Seller-App-PRD-runame', response_type: 'code', scope: EBAY_CONSENT_SCOPES.join(' '), state: 'csrf-state' });
    expect(url.searchParams.get('scope')!.split(' ')).toEqual([
      'https://api.ebay.com/oauth/api_scope/sell.marketing', 'https://api.ebay.com/oauth/api_scope/sell.marketing.readonly', 'https://api.ebay.com/oauth/api_scope/sell.account.readonly',
      'https://api.ebay.com/oauth/api_scope/commerce.identity.readonly']);
    expect(new URL(buildEbayAuthUrl({ clientId: 'a', ruName: 'r', state: 's', environment: 'sandbox', prompt: 'login' })).origin).toBe('https://auth.sandbox.ebay.com');
  });

  it('exchanges the code with Basic client credentials and the RuName and keeps the refresh token expiry', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ access_token: 'v^1.1#a', expires_in: 7200, refresh_token: 'v^1.1#r', refresh_token_expires_in: 47304000, token_type: 'User Access Token' })) as unknown as typeof fetch;
    const result = await exchangeEbayCode({ clientId: 'App-ID-123', clientSecret: 'cert', ruName: 'Seller-App-SBX-runame', code: 'v^1.1#i^1#code=', environment: 'sandbox' }, fetchImpl);
    expect(result.refreshToken).toBe('v^1.1#r');
    expect(result.accessToken).toBe('v^1.1#a');
    expect(result.refreshTokenExpiresAt).toBeGreaterThan(Date.now() / 1000 + 47_000_000);
    const [url, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!;
    expect(url).toBe('https://api.sandbox.ebay.com/identity/v1/oauth2/token');
    expect(init.headers).toMatchObject({ authorization: `Basic ${Buffer.from('App-ID-123:cert').toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' });
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({ grant_type: 'authorization_code', code: 'v^1.1#i^1#code=', redirect_uri: 'Seller-App-SBX-runame' });
    expect(init.redirect).toBe('error');
  });

  it('refreshes once with the API scopes (a subset of the consent scopes), reuses the access token and refreshes again after a 401', async () => {
    let unauthorized = true;
    const { provider, calls } = fixture([{ path: '/sell/account/v1/advertising_eligibility', reply: () => {
      if (calls.filter(call => call.url.pathname.endsWith('advertising_eligibility')).length === 2 && unauthorized) { unauthorized = false; return { status: 401, json: { errors: [{ errorId: 1001, message: 'Invalid access token' }] } }; }
      return { json: eligible };
    } }]);
    await provider.eligibility('EBAY_US');
    const tokens = () => calls.filter(call => call.url.pathname === '/identity/v1/oauth2/token');
    expect(tokens()).toHaveLength(1);
    expect(tokens()[0]!.url.origin).toBe('https://api.ebay.com');
    expect(form(tokens()[0]!)).toEqual({ grant_type: 'refresh_token', refresh_token: 'v^1.1#refresh-secret', scope: SCOPE });
    await provider.eligibility('EBAY_US');
    expect(tokens()).toHaveLength(2);
    expect(headers(calls.at(-1)!).authorization).toBe('Bearer v^1.1#access');
  });

  it('reads the immutable user ID from Identity getUser on the apiz host', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ userId: 'nY7PEkSJC', username: 'seller_handle', accountType: 'BUSINESS' })) as unknown as typeof fetch;
    await expect(getEbayUserId({ accessToken: 'v^1.1#a', environment: 'sandbox' }, fetchImpl)).resolves.toBe('nY7PEkSJC');
    const [url, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!;
    expect(url).toBe('https://apiz.sandbox.ebay.com/commerce/identity/v1/user/');
    expect(init.headers).toEqual({ authorization: 'Bearer v^1.1#a', accept: 'application/json' });
    const denied = vi.fn(async () => Response.json({ errors: [{ errorId: 1100 }] }, { status: 403 })) as unknown as typeof fetch;
    await expect(getEbayUserId({ accessToken: 'v^1.1#a' }, denied)).rejects.toThrow(/commerce\.identity\.readonly/);
    const empty = vi.fn(async () => Response.json({ username: 'seller_handle' })) as unknown as typeof fetch;
    await expect(getEbayUserId({ accessToken: 'v^1.1#a' }, empty)).rejects.toThrow(/no user ID/);
  });

  it('mints an application token with the client credentials grant and the public api_scope', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ access_token: 'v^1.1#app', expires_in: 7200, token_type: 'Application Access Token' })) as unknown as typeof fetch;
    const token = await requestEbayApplicationToken({ clientId: 'App-ID-123', clientSecret: 'cert' }, fetchImpl);
    expect(token.accessToken).toBe('v^1.1#app');
    expect(token.expiresAt).toBeGreaterThan(Date.now() + 7_000_000);
    const [url, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!;
    expect(url).toBe('https://api.ebay.com/identity/v1/oauth2/token');
    expect(init.headers).toMatchObject({ authorization: `Basic ${Buffer.from('App-ID-123:cert').toString('base64')}` });
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({ grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope' });
  });

  it('explains an expired or revoked refresh token without echoing secrets', async () => {
    const { provider } = fixture([{ method: 'POST', path: '/identity/v1/oauth2/token', reply: { status: 400, json: { error: 'invalid_grant', error_description: 'the provided authorization refresh token is invalid or was issued to another client' } } }]);
    const error = await provider.eligibility('EBAY_US').then(() => new Error('expected failure'), (e: Error) => e);
    expect(error.message).toMatch(/invalid_grant.*Connect eBay again/);
    expect(JSON.stringify(error)).not.toContain('refresh-secret');
  });

  it('uses the sandbox API host from configuration', async () => {
    const { provider, calls } = fixture([{ path: '/sell/account/v1/advertising_eligibility', reply: { json: eligible } }], { environment: 'sandbox' });
    await provider.eligibility('EBAY_US');
    expect(calls.every(call => call.url.origin === 'https://api.sandbox.ebay.com')).toBe(true);
  });
});

describe('eBay marketplace eligibility and accounts', () => {
  it('sends the marketplace header and program filter and lists only eligible marketplaces', async () => {
    const { provider, calls } = fixture([{ path: '/sell/account/v1/advertising_eligibility', reply: (_url, init) => ({ json: headers({ init })['x-ebay-c-marketplace-id'] === 'EBAY_DE' ? ineligible : eligible }) }]);
    const accounts = await provider.listAccounts();
    expect(accounts).toEqual([{ provider: 'ebay', id: 'EBAY_US', name: 'eBay US Promoted Listings (General (cost per sale), Priority (cost per click))', currency: 'USD', timezone: 'America/Los_Angeles', status: 'ELIGIBLE' }]);
    const checks = calls.filter(call => call.url.pathname === '/sell/account/v1/advertising_eligibility');
    expect(checks.map(call => headers(call)['x-ebay-c-marketplace-id'])).toEqual(['EBAY_US', 'EBAY_DE']);
    expect(checks[0]!.url.searchParams.get('program_types')).toBe('PROMOTED_LISTINGS_STANDARD,PROMOTED_LISTINGS_ADVANCED');
    expect(await provider.eligibility('EBAY_DE')).toEqual([
      { program: 'PROMOTED_LISTINGS_STANDARD', label: 'General (cost per sale)', status: 'INELIGIBLE', reason: 'NOT_ENOUGH_ACTIVITY', advice: expect.stringMatching(/within a few weeks/) },
      { program: 'PROMOTED_LISTINGS_ADVANCED', label: 'Priority (cost per click)', status: 'INELIGIBLE', reason: 'RESTRICTED', advice: expect.stringMatching(/invite-only/) },
    ]);
  });

  it('gives an actionable explanation when no selected marketplace is eligible', async () => {
    const { provider } = fixture([{ path: '/sell/account/v1/advertising_eligibility', reply: { json: ineligible } }], { marketplaces: ['EBAY_GB'] });
    await expect(provider.listAccounts()).rejects.toThrow(/EBAY_GB: General \(cost per sale\) NOT_ENOUGH_ACTIVITY, Priority \(cost per click\) RESTRICTED.*Above Standard or Top Rated/);
  });

  it('rejects unsupported marketplaces and accounts outside the connection', async () => {
    expect(() => fixture([], { marketplaces: ['EBAY_JP'] })).toThrow(/unsupported/);
    const { provider, calls } = fixture([], { marketplaces: ['EBAY_US'] });
    await expect(provider.listCampaigns('EBAY_DE')).rejects.toThrow(/connected marketplaces/);
    expect(calls).toHaveLength(0);
  });

  it('maps eBay error IDs to provider codes and seller guidance', async () => {
    const { provider } = fixture([{ path: '/sell/marketing/v1/ad_campaign', reply: { status: 409, json: { errors: [{ errorId: 35077, domain: 'API_MARKETING', category: 'BUSINESS', message: 'To use promoted listings, you need to improve your seller level to Top Rated or Above Standard and have enough recent sales activity.' }] } } }]);
    await expect(provider.listCampaigns('EBAY_US')).rejects.toMatchObject({
      code: 'PROVIDER_ERROR', message: expect.stringMatching(/error 35077.*ebay_advertising_eligibility/), details: { http_status: 409, provider_code: '35077' },
    });
  });
});

describe('eBay campaigns and promoted listings', () => {
  it('pages getCampaigns with limit and offset and keeps only the selected marketplace', async () => {
    const pages = [[general, german], [priority]];
    const { provider, calls } = fixture([{ path: '/sell/marketing/v1/ad_campaign', reply: url => {
      const offset = Number(url.searchParams.get('offset'));
      const page = offset === 0 ? pages[0]! : pages[1]!;
      return { json: { campaigns: page, total: 3, limit: 500, offset, ...(offset === 0 ? { next: 'https://api.ebay.com/sell/marketing/v1/ad_campaign?limit=500&offset=2' } : {}) } };
    } }]);
    expect((await provider.listCampaigns('EBAY_US')).map(c => c.campaignId)).toEqual(['10001', '20002']);
    const reads = calls.filter(call => call.url.pathname === '/sell/marketing/v1/ad_campaign');
    expect(reads.map(call => Object.fromEntries(call.url.searchParams))).toEqual([{ limit: '500', offset: '0' }, { limit: '500', offset: '2' }]);
    expect(reads.every(call => headers(call)['x-ebay-c-marketplace-id'] === undefined)).toBe(true);
  });

  it('refuses overlapping or empty intermediate pages', async () => {
    const overlap = fixture([{ path: '/sell/marketing/v1/ad_campaign', reply: url => ({ json: { campaigns: [general], total: 3, offset: Number(url.searchParams.get('offset')) } }) }]);
    await expect(overlap.provider.listCampaigns('EBAY_US')).rejects.toThrow(/overlapping/);
    const empty = fixture([{ path: '/sell/marketing/v1/ad_campaign', reply: { json: { campaigns: [], total: 3, offset: 0 } } }]);
    await expect(empty.provider.listCampaigns('EBAY_US')).rejects.toThrow(/empty intermediate page/);
  });

  it('lists promoted listings of a campaign with pagination, bound to the marketplace', async () => {
    const ads = Array.from({ length: 3 }, (_, i) => ({ adId: `ad-${i}`, listingId: `11000${i}`, bidPercentage: '5.0' }));
    const { provider, calls } = fixture([campaignRoute(general), { path: '/sell/marketing/v1/ad_campaign/10001/ad', reply: url => {
      const offset = Number(url.searchParams.get('offset')), limit = Number(url.searchParams.get('limit'));
      return { json: { ads: ads.slice(offset, offset + limit), total: 3, offset, limit } };
    } }]);
    const result = await provider.listAds('EBAY_US', '10001', 2);
    expect(result).toMatchObject({ campaign_id: '10001', funding_model: 'COST_PER_SALE', items: ads.slice(0, 2), total: 3, truncated: true });
    expect(calls.find(call => call.url.pathname.endsWith('/ad'))!.url.searchParams.get('limit')).toBe('2');
    await expect(provider.listAds('EBAY_DE', '10001', 10)).rejects.toThrow(/belongs to EBAY_US/);
  });
});

const gzip = (text: string) => new Uint8Array(gzipSync(Buffer.from(text)));
const tsv = (rows: string[][]) => gzip(rows.map(row => row.join('\t')).join('\n') + '\n');
function reportRoutes(reports: { cps?: Uint8Array<ArrayBuffer>; cpc?: Uint8Array<ArrayBuffer> }, statuses: string[] = ['PENDING', 'SUCCESS']): Route[] {
  const polls: Record<string, number> = {};
  return [
    { method: 'POST', path: '/sell/marketing/v1/ad_report_task', reply: (_url, init) => {
      const id = json({ init }).fundingModels[0] === 'COST_PER_SALE' ? 'task-cps' : 'task-cpc';
      return { status: 202, headers: { location: `https://api.ebay.com/sell/marketing/v1/ad_report_task/${id}` } };
    } },
    { path: /^\/sell\/marketing\/v1\/ad_report_task\/task-(cps|cpc)$/, reply: url => {
      const id = url.pathname.split('/').at(-1)!;
      const status = statuses[Math.min(polls[id] = (polls[id] ?? -1) + 1, statuses.length - 1)]!;
      return { json: { reportTaskId: id, reportTaskStatus: status, ...(status === 'SUCCESS' ? { reportId: `report-${id}`, reportHref: `https://api.ebay.com/sell/marketing/v1/ad_report/report-${id}` } : {}), ...(status === 'FAILED' ? { reportTaskStatusMessage: 'Report data threshold exceeded.' } : {}) } };
    } },
    { path: /^\/sell\/marketing\/v1\/ad_report\/report-task-(cps|cpc)$/, reply: url => ({
      status: 200, body: url.pathname.endsWith('cps') ? reports.cps : reports.cpc, headers: { 'content-type': 'application/octet-stream' },
    }) },
  ];
}
const cpsReport = tsv([
  ['campaign_id', 'campaign_name', 'day', 'impressions', 'clicks', 'ad_fees', 'sales', 'sale_amount'],
  ['10001', 'General rules', '2026-11-01', '1000', '40', '12.50', '2', '250.00'],
  ['10001', 'General rules', '2026-11-02', '500', '10', '', '0', ''],
]);
const cpcReport = tsv([
  ['campaign_id', 'campaign_name', 'cpc_impressions', 'cpc_clicks', 'cpc_ad_fees_listingsite_currency', 'cpc_attributed_sales', 'cpc_sale_amount_listingsite_currency'],
  ['20002', 'Priority search', '2,000', '80', '40.00', '4', '400.00'],
  ['99999', 'Other marketplace campaign', '1', '1', '1.00', '0', '0'],
]);

describe('eBay Promoted Listings reports', () => {
  it('creates one task per funding model, polls, downloads the gzip TSV and normalizes in the marketplace currency', async () => {
    const { provider, calls } = fixture([campaignsRoute([general, priority, german]), ...reportRoutes({ cps: cpsReport, cpc: cpcReport })], { marketplaces: ['EBAY_US'] });
    const report = await provider.report({ accountIds: ['EBAY_US'], level: 'campaign', metrics: ['spend', 'impressions', 'clicks', 'conversions', 'conversion_value', 'roas', 'cpa'], dateRange: { start: '2026-11-01', end: '2026-11-02' } });
    expect(report.rows).toEqual([
      { provider: 'ebay', accountId: 'EBAY_US', currency: 'USD', entity: { level: 'campaign', id: '10001', name: 'General rules', status: 'RUNNING' },
        metrics: { spend: 12.5, impressions: 1500, clicks: 50, conversions: 2, conversion_value: 250, roas: 20, cpa: 6.25 } },
      { provider: 'ebay', accountId: 'EBAY_US', currency: 'USD', entity: { level: 'campaign', id: '20002', name: 'Priority search', status: 'PAUSED' },
        metrics: { spend: 40, impressions: 2000, clicks: 80, conversions: 4, conversion_value: 400, roas: 10, cpa: 10 } },
    ]);
    const tasks = calls.filter(call => call.init.method === 'POST' && call.url.pathname === '/sell/marketing/v1/ad_report_task');
    expect(json(tasks[0]!)).toEqual({
      reportType: 'CAMPAIGN_PERFORMANCE_SUMMARY_REPORT', reportFormat: 'TSV_GZIP', marketplaceId: 'EBAY_US', fundingModels: ['COST_PER_SALE'], campaignIds: ['10001'],
      dimensions: [{ dimensionKey: 'campaign_id', annotationKeys: ['campaign_name'] }, { dimensionKey: 'day' }],
      metricKeys: ['impressions', 'clicks', 'ad_fees', 'sales', 'sale_amount'],
      dateFrom: '2026-11-01T00:00:00-07:00', dateTo: '2026-11-02T23:59:59-08:00',
    });
    expect(json(tasks[1]!)).toEqual({
      reportType: 'ALL_CAMPAIGN_PERFORMANCE_SUMMARY_REPORT', reportFormat: 'TSV_GZIP', marketplaceId: 'EBAY_US', fundingModels: ['COST_PER_CLICK'],
      dimensions: [{ dimensionKey: 'campaign_id', annotationKeys: ['campaign_name'] }],
      metricKeys: ['cpc_impressions', 'cpc_clicks', 'cpc_ad_fees_listingsite_currency', 'cpc_attributed_sales', 'cpc_sale_amount_listingsite_currency'],
      dateFrom: '2026-11-01T00:00:00-07:00', dateTo: '2026-11-02T23:59:59-08:00',
    });
    expect(headers(tasks[0]!)['content-type']).toBe('application/json');
    expect(calls.filter(call => /ad_report_task\/task-cps$/.test(call.url.pathname))).toHaveLength(2);
    expect(calls.some(call => call.url.pathname === '/sell/marketing/v1/ad_report/report-task-cps')).toBe(true);
  });

  it('takes today from the time zone of each marketplace', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-27T03:00:00Z'), toFake: ['Date'] });
    const { provider, calls } = fixture([campaignsRoute([general, german]), ...reportRoutes({ cps: gzip('') })], { marketplaces: ['EBAY_US', 'EBAY_DE'] });
    await provider.report({ accountIds: ['EBAY_US', 'EBAY_DE'], level: 'campaign', metrics: ['spend'], dateRange: 'today' });
    const tasks = calls.filter(call => call.init.method === 'POST' && call.url.pathname === '/sell/marketing/v1/ad_report_task');
    expect(tasks.map(call => json(call).dateFrom)).toEqual(['2026-12-26T00:00:00-08:00', '2026-12-27T00:00:00+01:00']);
  });

  it('keeps missing metrics absent instead of zero and sums account totals', async () => {
    const sparse = tsv([
      ['campaign_id', 'impressions', 'clicks', 'ad_fees', 'sales', 'sale_amount'],
      ['10001', '100', '0', '', '', ''],
    ]);
    const { provider } = fixture([campaignsRoute([general]), ...reportRoutes({ cps: sparse })], { marketplaces: ['EBAY_US'] });
    const campaign = await provider.report({ accountIds: ['EBAY_US'], level: 'campaign', metrics: ['spend', 'impressions', 'clicks', 'ctr', 'cpc', 'conversions'], dateRange: { start: '2026-11-01', end: '2026-11-01' } });
    expect(campaign.rows[0]!.metrics).toEqual({ impressions: 100, clicks: 0, ctr: 0 });
    const mixed = fixture([campaignsRoute([general, priority]), ...reportRoutes({ cps: sparse, cpc: cpcReport })], { marketplaces: ['EBAY_US'] });
    const partial = await mixed.provider.report({ accountIds: ['EBAY_US'], level: 'account', metrics: ['spend', 'impressions', 'clicks', 'cpc', 'conversions'], dateRange: { start: '2026-11-01', end: '2026-11-01' } });
    expect(partial.rows[0]!.metrics).toEqual({ impressions: 2100, clicks: 80 });
    const both = fixture([campaignsRoute([general, priority]), ...reportRoutes({ cps: cpsReport, cpc: cpcReport })], { marketplaces: ['EBAY_US'] });
    const account = await both.provider.report({ accountIds: ['EBAY_US'], level: 'account', metrics: ['spend', 'impressions', 'conversions'], dateRange: { start: '2026-11-01', end: '2026-11-02' } });
    expect(account.rows).toEqual([{ provider: 'ebay', accountId: 'EBAY_US', currency: 'USD', entity: { level: 'account', id: 'EBAY_US', name: 'eBay US' }, metrics: { spend: 52.5, impressions: 3500, conversions: 6 } }]);
  });

  it.each([['has a sale', '1'], ['does not say how many sales it had', '']])('leaves out the fees when one day lacks them and %s', async (_name, sales) => {
    const cps = tsv([
      ['campaign_id', 'day', 'impressions', 'clicks', 'ad_fees', 'sales', 'sale_amount'],
      ['10001', '2026-11-01', '100', '5', '12.50', '2', '250.00'],
      ['10001', '2026-11-02', '100', '5', '', sales, ''],
      ['10001', '2026-11-03', '100', '5', '4.00', '1', '80.00'],
    ]);
    for (const level of ['campaign', 'account'] as const) {
      const { provider } = fixture([campaignsRoute([general]), ...reportRoutes({ cps })], { marketplaces: ['EBAY_US'] });
      const report = await provider.report({ accountIds: ['EBAY_US'], level, metrics: ['spend', 'clicks', 'conversion_value', 'cpc', 'roas'], dateRange: { start: '2026-11-01', end: '2026-11-03' } });
      expect(report.rows[0]!.metrics).toEqual({ clicks: 15 });
    }
  });

  it('returns no rows for an empty report or a marketplace without campaigns', async () => {
    const { provider } = fixture([campaignsRoute([general]), ...reportRoutes({ cps: gzip('') })], { marketplaces: ['EBAY_US'] });
    expect(await provider.report({ accountIds: ['EBAY_US'], level: 'campaign', metrics: ['spend'], dateRange: { start: '2026-11-01', end: '2026-11-01' } })).toEqual({ rows: [] });
    const headerOnly = fixture([campaignsRoute([general]), ...reportRoutes({ cps: tsv([['campaign_id', 'impressions', 'clicks', 'ad_fees', 'sales', 'sale_amount']]) })], { marketplaces: ['EBAY_US'] });
    expect((await headerOnly.provider.report({ accountIds: ['EBAY_US'], level: 'account', metrics: ['spend'], dateRange: { start: '2026-11-01', end: '2026-11-01' } })).rows).toEqual([]);
    const none = fixture([campaignsRoute([german])], { marketplaces: ['EBAY_US', 'EBAY_DE'] });
    expect((await none.provider.report({ accountIds: ['EBAY_US'], level: 'campaign', metrics: ['spend'], dateRange: { start: '2026-11-01', end: '2026-11-01' } })).rows).toEqual([]);
    expect(none.calls.some(call => call.url.pathname.includes('ad_report'))).toBe(false);
  });

  it('surfaces failed and unfinished report tasks and unsupported levels', async () => {
    const failed = fixture([campaignsRoute([general]), ...reportRoutes({}, ['FAILED'])], { marketplaces: ['EBAY_US'] });
    await expect(failed.provider.report({ accountIds: ['EBAY_US'], level: 'campaign', metrics: ['spend'], dateRange: { start: '2026-11-01', end: '2026-11-01' } }))
      .rejects.toMatchObject({ message: expect.stringMatching(/threshold exceeded/), details: { report_task_id: 'task-cps' } });
    const slow = fixture([campaignsRoute([general]), ...reportRoutes({}, ['PENDING'])], { marketplaces: ['EBAY_US'] });
    await expect(slow.provider.report({ accountIds: ['EBAY_US'], level: 'campaign', metrics: ['spend'], dateRange: { start: '2026-11-01', end: '2026-11-01' } })).rejects.toThrow(/still being generated/);
    expect(slow.calls.filter(call => call.url.pathname.endsWith('task-cps')).length).toBe(10);
    await expect(slow.provider.report({ level: 'ad', metrics: ['spend'], dateRange: 'yesterday' })).rejects.toThrow(/account and campaign levels/);
  });

  it('fails closed on unrecognized report columns or values', () => {
    expect(() => parseCampaignReport('Campaign\tSpend\n1\t2\n', 'COST_PER_SALE')).toThrow(/recognizable header/);
    expect(() => parseCampaignReport('campaign_id\timpressions\tclicks\tad_fees\tsales\tsale_amount\n1\t1\t1\t$5\t0\t0\n', 'COST_PER_SALE')).toThrow(/ad_fees/);
    const withPreamble = parseCampaignReport('Report: Campaign performance\n\ncampaign_id\timpressions\tclicks\tad_fees\tsales\tsale_amount\n7\t3\t1\t0.10\t0\t0\n', 'COST_PER_SALE');
    expect(withPreamble.get('7')!.totals).toEqual({ impressions: 3, clicks: 1, ad_fees: 0.1, sales: 0, sale_amount: 0 });
  });

  it('cuts report windows at marketplace-local midnight and never asks for future data', () => {
    expect(localTimestamp('2026-07-01', '00:00:00', 'Europe/Berlin')).toBe('2026-07-01T00:00:00+02:00');
    expect(localTimestamp('2026-01-15', '23:59:59', 'Australia/Sydney')).toBe('2026-01-15T23:59:59+11:00');
    const now = new Date('2026-12-03T15:30:00Z');
    expect(reportWindow({ start: '2026-12-01', end: '2026-12-03' }, 'EBAY_GB', now)).toEqual({ dateFrom: '2026-12-01T00:00:00+00:00', dateTo: '2026-12-03T15:29:00+00:00' });
    expect(() => reportWindow({ start: '2026-12-04', end: '2026-12-04' }, 'EBAY_GB', now)).toThrow(/future/);
    expect(() => reportWindow({ start: '2026-12-04', end: '2026-12-04' }, 'EBAY_US', new Date('2026-12-03T05:00:00Z'))).toThrow(/future/);
    const today = { start: '2026-12-03', end: '2026-12-03' };
    expect(reportWindow(today, 'EBAY_US', new Date('2026-12-03T08:00:30Z'))).toBeUndefined();
    expect(reportWindow(today, 'EBAY_US', new Date('2026-12-03T08:02:30Z'))).toEqual({ dateFrom: '2026-12-03T00:00:00-08:00', dateTo: '2026-12-03T00:01:00-08:00' });
  });

  it.each([['today', '2026-12-03T08:00:30Z'], ['this_month', '2026-12-01T08:00:30Z']] as const)('has no rows for %s in the first minute of the day in the marketplace', async (dateRange, now) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
    const { provider, calls } = fixture([campaignsRoute([general])], { marketplaces: ['EBAY_US'] });
    expect(await provider.report({ accountIds: ['EBAY_US'], level: 'account', metrics: ['spend'], dateRange })).toEqual({ rows: [] });
    expect(calls.some(call => call.init.method === 'POST' && call.url.pathname.includes('ad_report'))).toBe(false);
  });
});

describe('eBay guarded writes', () => {
  it('previews a pause without a mutation and applies exactly the previewed pause', async () => {
    const { provider, api } = fixture([campaignRoute(general, { campaignStatus: 'PAUSED' }), { method: 'POST', path: '/sell/marketing/v1/ad_campaign/10001/pause', reply: { status: 204 } }]);
    const op = { provider: 'ebay', accountId: 'EBAY_US', tool: 'ebay_set_campaign_status', kind: 'update' as const, payload: { campaign_id: '10001', status: 'paused' } };
    const preview = await provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ serverValidated: false, budgetDeltas: [], fieldChanges: [{ field: 'status', before: 'RUNNING', after: 'PAUSED' }] });
    expect(api('POST')).toHaveLength(0);
    expect(await provider.applyWrite(op, guard)).toEqual({ applied: true, resourceIds: ['10001'] });
    expect(api('POST').map(call => call.url.pathname)).toEqual(['/sell/marketing/v1/ad_campaign/10001/pause']);
    expect(api('POST')[0]!.init.body).toBeUndefined();
  });

  it('resumes only paused campaigns and explains system pauses', async () => {
    const { provider, api } = fixture([campaignRoute(priority), { method: 'POST', path: '/sell/marketing/v1/ad_campaign/20002/resume', reply: { status: 204 } }]);
    const op = { provider: 'ebay', accountId: 'EBAY_US', tool: 'ebay_set_campaign_status', kind: 'update' as const, payload: { campaign_id: '20002', status: 'active' } };
    expect(await provider.applyWrite(op, guard)).toMatchObject({ applied: true, warnings: [expect.stringMatching(/PAUSED/)] });
    expect(api('POST').map(call => call.url.pathname)).toEqual(['/sell/marketing/v1/ad_campaign/20002/resume']);
    const system = fixture([campaignRoute({ ...general, campaignStatus: 'SYSTEM_PAUSED' })]);
    await expect(system.provider.previewWrite({ ...op, payload: { campaign_id: '10001', status: 'active' } }, guard)).rejects.toThrow(/Below Standard/);
  });

  it('updates a Priority daily budget in currency units and reports the delta in micros', async () => {
    const { provider, api } = fixture([campaignRoute(priority, { budget: { daily: { amount: { currency: 'USD', value: '55.25' } } } }),
      { method: 'POST', path: '/sell/marketing/v1/ad_campaign/20002/update_campaign_budget', reply: { status: 204 } }]);
    const op = { provider: 'ebay', accountId: 'EBAY_US', tool: 'ebay_set_budget', kind: 'update' as const, payload: { campaign_id: '20002', budget_micros: 55_250_000 } };
    const preview = await provider.previewWrite(op, guard);
    expect(preview.budgetDeltas).toEqual([{ target: 'campaign 20002 daily budget', currency: 'USD', fromMicros: 50_000_000, toMicros: 55_250_000 }]);
    expect(preview.fieldChanges).toEqual([{ field: 'daily_budget', before: '50.00 USD', after: '55.25 USD' }]);
    expect(api('POST')).toHaveLength(0);
    expect(await provider.applyWrite(op, guard)).toEqual({ applied: true, resourceIds: ['20002'] });
    expect(json(api('POST')[0]!)).toEqual({ daily: { amount: { currency: 'USD', value: '55.25' } } });
    await expect(provider.previewWrite({ ...op, payload: { campaign_id: '20002', budget_micros: 55_500_000 } }, guard)).rejects.toThrow(/at least 0.50 USD/);
    await expect(provider.previewWrite({ ...op, payload: { campaign_id: '20002', budget_micros: 50_005_000 } }, guard)).rejects.toThrow(/whole cents/);
  });

  it('keeps the General ad rate a percentage, separate from currency budgets', async () => {
    const { provider, api } = fixture([campaignRoute(general, { fundingStrategy: { ...general.fundingStrategy, bidPercentage: '6.5' } }), campaignRoute(priority),
      { method: 'POST', path: '/sell/marketing/v1/ad_campaign/10001/update_ad_rate_strategy', reply: { status: 204 } }]);
    const op = { provider: 'ebay', accountId: 'EBAY_US', tool: 'ebay_set_ad_rate', kind: 'update' as const, payload: { campaign_id: '10001', bid_percentage: 6.5 } };
    const preview = await provider.previewWrite(op, guard);
    expect(preview).toMatchObject({ budgetDeltas: [], fieldChanges: [{ field: 'ad_rate_percent', before: '5.0%', after: '6.5%' }] });
    expect(await provider.applyWrite(op, guard)).toEqual({ applied: true, resourceIds: ['10001'] });
    expect(json(api('POST')[0]!)).toEqual({ adRateStrategy: 'FIXED', bidPercentage: '6.5' });
    await expect(provider.previewWrite({ ...op, payload: { campaign_id: '10001', bid_percentage: 6.55 } }, guard)).rejects.toThrow(/one decimal/);
    await expect(provider.previewWrite({ ...op, payload: { campaign_id: '10001', bid_percentage: 1.5 } }, guard)).rejects.toThrow();
    await expect(provider.previewWrite({ ...op, payload: { campaign_id: '20002', bid_percentage: 6 } }, guard)).rejects.toThrow(/campaign_set_budget/);
    await expect(provider.previewWrite({ ...op, tool: 'ebay_set_budget', payload: { campaign_id: '10001', budget_micros: 10_000_000 } }, guard)).rejects.toThrow(/ebay_set_ad_rate/);
    expect(api('POST')).toHaveLength(1);
  });

  it('refuses dynamic or listing-based General campaigns and campaigns from another marketplace', async () => {
    const op = { provider: 'ebay', accountId: 'EBAY_US', tool: 'ebay_set_ad_rate', kind: 'update' as const, payload: { campaign_id: '10001', bid_percentage: 7 } };
    const dynamic = fixture([campaignRoute({ ...general, fundingStrategy: { ...general.fundingStrategy, adRateStrategy: 'DYNAMIC' } })]);
    await expect(dynamic.provider.previewWrite(op, guard)).rejects.toThrow(/DYNAMIC/);
    const keyed = fixture([campaignRoute({ ...general, campaignCriterion: undefined })]);
    await expect(keyed.provider.previewWrite(op, guard)).rejects.toThrow(/rules-based/);
    const foreign = fixture([campaignRoute({ ...german, campaignId: '10001' })]);
    await expect(foreign.provider.previewWrite(op, guard)).rejects.toThrow(/belongs to EBAY_DE/);
    expect([dynamic, keyed, foreign].every(entry => entry.api('POST').length === 0)).toBe(true);
  });
});

describe('eBay module wiring', () => {
  it('previews and applies each write through the policy gate and enforces the budget cap', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'adport-ebay-policy-')); dirs.push(home);
    vi.stubEnv('ADPORT_HOME', home);
    const { provider, api } = fixture([
      { path: '/sell/account/v1/advertising_eligibility', reply: { json: eligible } },
      campaignsRoute([general, priority, german]), campaignRoute(general), campaignRoute(priority),
      { path: '/sell/marketing/v1/ad_campaign/20002/ad', reply: { json: { ads: [{ adId: '900', listingId: '110000000001', adStatus: 'PAUSED' }], total: 1 } } },
      { method: 'POST', path: /^\/sell\/marketing\/v1\/ad_campaign\/\d+\/(pause|resume|update_campaign_budget|update_ad_rate_strategy)$/, reply: { status: 204 } },
    ], { marketplaces: ['EBAY_US'] });
    const runtime = await createContext({ providerModules: [{ provider, tools: ebayTools(provider) }] });
    const cases = [
      ['ebay_set_campaign_status', { campaign_id: '10001', status: 'paused' }],
      ['ebay_set_budget', { campaign_id: '20002', budget_micros: 60_000_000 }],
      ['ebay_set_ad_rate', { campaign_id: '10001', bid_percentage: 7.5 }],
    ] as const;
    for (const [tool, fields] of cases) {
      const args = { account_id: 'EBAY_US', ...fields };
      const before = api('POST').length;
      const preview = await runtime.registry.call(tool, args, runtime.ctx) as { pending_operation_id: string };
      expect(preview).toMatchObject({ status: 'pending_validation', applied: false, preview: { serverValidated: false } });
      expect(api('POST')).toHaveLength(before);
      expect(await runtime.registry.call(tool, { ...args, pending_operation_id: preview.pending_operation_id }, runtime.ctx)).toMatchObject({ status: 'applied', applied: true });
      expect(api('POST')).toHaveLength(before + 1);
    }
    await expect(runtime.registry.call('ebay_set_budget', { account_id: 'EBAY_US', campaign_id: '20002', budget_micros: 500_000_000 }, runtime.ctx)).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    expect(api('POST')).toHaveLength(cases.length);
    expect(provider.standardActions().pauseCampaign!('EBAY_US', '10001')).toEqual({ tool: 'ebay_set_campaign_status', input: { account_id: 'EBAY_US', campaign_id: '10001', status: 'paused' } });
    expect(await runtime.registry.call('campaigns_list', { provider: 'ebay', account_id: 'EBAY_US' }, runtime.ctx)).toEqual({
      provider: 'ebay', account_id: 'EBAY_US', truncated: false,
      campaigns: [{ id: '10001', name: 'General rules', status: 'RUNNING' }, { id: '20002', name: 'Priority search', status: 'PAUSED' }] });
    expect(await runtime.registry.call('ads_list', { provider: 'ebay', account_id: 'EBAY_US', campaign_id: '20002' }, runtime.ctx)).toMatchObject({ ads: [{ id: '900', name: '110000000001', status: 'PAUSED', campaign_id: '20002' }] });
  });

  it('loads from stored credentials or EBAY_* variables and registers the tools once', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'adport-ebay-')); dirs.push(dir);
    const store = new CredentialStore(dir);
    for (const name of ['EBAY_CLIENT_ID', 'EBAY_CLIENT_SECRET', 'EBAY_REFRESH_TOKEN', 'EBAY_ENVIRONMENT', 'EBAY_MARKETPLACE_IDS']) vi.stubEnv(name, '');
    expect(await createEbayModule(store)).toBeUndefined();
    vi.stubEnv('EBAY_CLIENT_ID', 'env-app'); vi.stubEnv('EBAY_CLIENT_SECRET', 'env-cert'); vi.stubEnv('EBAY_REFRESH_TOKEN', 'env-refresh');
    expect(await resolveEbayConnection(store)).toMatchObject({ clientId: 'env-app', environment: 'production' });
    vi.stubEnv('EBAY_ENVIRONMENT', 'sandbox');
    const module = await createEbayModule(store);
    expect(module?.provider.id).toBe('ebay');
    const names = module!.tools.map(tool => tool.name);
    expect(names).toEqual(['ebay_advertising_eligibility', 'ebay_list_campaigns', 'ebay_ads', 'ebay_set_campaign_status', 'ebay_set_ad_status', 'ebay_rename_campaign', 'ebay_set_campaign_schedule', 'ebay_end_campaign', 'ebay_delete_campaign', 'ebay_set_budget', 'ebay_set_ad_rate']);
    expect(module!.tools.filter(tool => tool.annotations.readOnly).map(tool => tool.name)).toEqual(names.slice(0, 3));
    for (const tool of module!.tools.filter(t => !t.annotations.readOnly)) expect(tool.input.shape.pending_operation_id).toBeDefined();
    vi.stubEnv('EBAY_ENVIRONMENT', 'staging');
    await expect(createEbayModule(store)).rejects.toThrow(/production or sandbox/);
    await store.set({ provider: 'ebay', source: 'byo', data: { client_id: 'a', client_secret: 'b', refresh_token: 'c', environment: 'production', marketplaces: 'EBAY_GB' } });
    expect((await createEbayModule(store))?.provider.id).toBe('ebay');
  });
});

// Sell Marketing OpenAPI read 2026-12-25: bulkUpdateAdsStatus takes adId and adStatus (ACTIVE, PAUSED, ARCHIVED) and answers for each ad.
describe('pausing one eBay ad', () => {
  const op = (campaign_id = '20002', status = 'paused') => ({ provider: 'ebay', accountId: 'EBAY_US', tool: 'ebay_set_ad_status', kind: 'update' as const, payload: { campaign_id, ad_id: '900', status } });
  const base = '/sell/marketing/v1/ad_campaign/20002', update = `${base}/bulk_update_ads_status`;
  const ad = { adId: '900', listingId: '110000000001', adGroupId: '77', adStatus: 'ACTIVE' };
  it('previews with a read and sends only that ad', async () => {
    const { provider, api } = fixture([campaignRoute(priority), { path: `${base}/ad/900`, reply: () => ({ json: { ...ad, adStatus: api('POST').length ? 'PAUSED' : 'ACTIVE' } }) },
      { method: 'POST', path: update, reply: { json: { responses: [{ adId: '900', statusCode: 200, errors: [] }] } } }]);
    expect(await provider.previewWrite(op(), guard)).toMatchObject({ changes: ['~ 900 adStatus: ACTIVE → PAUSED'], budgetDeltas: [] });
    await expect(provider.previewWrite(op('20002', 'active'), guard)).rejects.toThrow(/already ACTIVE/);
    expect(api('POST')).toHaveLength(0);
    expect(await provider.applyWrite(op(), guard)).toEqual({ applied: true, resourceIds: ['900'] });
    expect(api('POST').map(call => [call.url.pathname, JSON.parse(String(call.init.body))])).toEqual([[update, { requests: [{ adId: '900', adStatus: 'PAUSED' }] }]]);
  });
  it('refuses General campaigns and reports an error inside a successful answer', async () => {
    const refused = fixture([campaignRoute(general)]);
    await expect(refused.provider.previewWrite(op('10001'), guard)).rejects.toThrow(/Priority.*campaign_set_status/);
    const failed = fixture([campaignRoute(priority), { path: `${base}/ad/900`, reply: { json: ad } },
      { method: 'POST', path: update, reply: { status: 207, json: { responses: [{ adId: '900', statusCode: 400, errors: [{ errorId: 36160 }] }] } } }]);
    await expect(failed.provider.applyWrite(op(), guard)).rejects.toThrow(/not changed \(error 36160\)/);
  });
});

// Sell Marketing v1.23.2 read 2026-12-23: end returns 204 for RUNNING or PAUSED campaigns; only ended campaigns can be deleted.
describe('ending and deleting eBay campaigns', () => {
  const op = (tool: string) => ({ provider: 'ebay', accountId: 'EBAY_US', tool, kind: 'remove' as const, payload: { campaign_id: '10001' } });
  it('ends a campaign and says when eBay is still ending it', async () => {
    const { provider, api } = fixture([campaignRoute(general, { campaignStatus: 'ENDING_SOON' }), { method: 'POST', path: '/sell/marketing/v1/ad_campaign/10001/end', reply: { status: 204 } }]);
    expect(await provider.previewWrite(op('ebay_end_campaign'), guard)).toMatchObject({ fieldChanges: [{ field: 'status', before: 'RUNNING', after: 'ENDED' }] });
    expect(api('POST')).toHaveLength(0);
    expect(await provider.applyWrite(op('ebay_end_campaign'), guard)).toMatchObject({ applied: true, resourceIds: ['10001'], warnings: [expect.stringContaining('ENDING_SOON')] });
    expect(api('POST').map(call => call.url.pathname)).toEqual(['/sell/marketing/v1/ad_campaign/10001/end']);
  });
  it('deletes only ended campaigns', async () => {
    const path = '/sell/marketing/v1/ad_campaign/10001', ended = { ...general, campaignStatus: 'ENDED' };
    const { provider, api } = fixture([campaignRoute(ended), { method: 'DELETE', path, reply: { status: 204 } }]);
    expect((await provider.previewWrite(op('ebay_delete_campaign'), guard)).changes[0]).toContain('- campaign 10001');
    expect(api('DELETE')).toHaveLength(0);
    expect(await provider.applyWrite(op('ebay_delete_campaign'), guard)).toEqual({ applied: true, resourceIds: ['10001'] });
    expect(api('DELETE').map(call => [call.url.pathname, call.init.body])).toEqual([[path, undefined]]);
    await expect(provider.previewWrite(op('ebay_end_campaign'), guard)).rejects.toThrow('only RUNNING or PAUSED');
    await expect(fixture([campaignRoute(general)]).provider.previewWrite(op('ebay_delete_campaign'), guard)).rejects.toThrow('End it first');
  });
});

// updateCampaignIdentification replaces name, start and end together and returns 204; Sell Marketing v1.23.2 read 2026-12-23.
describe('renaming eBay campaigns', () => {
  const op = (name: string) => ({ provider: 'ebay', accountId: 'EBAY_US', tool: 'ebay_rename_campaign', kind: 'update' as const, payload: { campaign_id: '10001', name } });
  const update: Route = { method: 'POST', path: '/sell/marketing/v1/ad_campaign/10001/update_campaign_identification', reply: { status: 204 } };
  it('sends the current dates again, so the end date stays', async () => {
    const { provider, api } = fixture([campaignRoute({ ...general, endDate: '2027-01-01T00:00:00Z' }, { campaignName: 'New' }), update]);
    expect((await provider.previewWrite(op('New'), guard)).changes).toEqual(['~ campaign 10001 name: General rules → New']);
    expect(api('POST')).toHaveLength(0);
    expect(await provider.applyWrite(op('New'), guard)).toEqual({ applied: true, resourceIds: ['10001'] });
    expect(JSON.parse(String(api('POST')[0]!.init.body))).toEqual({ campaignName: 'New', startDate: '2026-01-01T00:00:00Z', endDate: '2027-01-01T00:00:00Z' });
  });
  it('leaves out an end date that does not exist and says when eBay still lists the old name', async () => {
    const { provider, api } = fixture([campaignRoute(general), update]);
    expect(await provider.applyWrite(op('New'), guard)).toMatchObject({ applied: true, warnings: [expect.stringContaining('"General rules"')] });
    expect(JSON.parse(String(api('POST')[0]!.init.body))).toEqual({ campaignName: 'New', startDate: '2026-01-01T00:00:00Z' });
    await expect(provider.previewWrite(op('a <b>'), guard)).rejects.toThrow('does not allow < or >');
  });
});

// Same call as the rename: errors 35026, 35035, 35055 and 35063 in Sell Marketing v1.23.2 give the rules, read 2026-12-26.
describe('dates of eBay campaigns', () => {
  const op = (payload: Record<string, unknown>) => ({ provider: 'ebay', accountId: 'EBAY_US', tool: 'ebay_set_campaign_schedule', kind: 'update' as const, payload: { campaign_id: '10001', ...payload } });
  const update: Route = { method: 'POST', path: '/sell/marketing/v1/ad_campaign/10001/update_campaign_identification', reply: { status: 204 } };
  it('sends the name and start again when only the end moves', async () => {
    const { provider, api } = fixture([campaignRoute(general, { endDate: '2099-01-01T00:00:00Z' }), update]), change = op({ end_time: '2099-01-01T01:00:00+01:00' });
    expect(await provider.previewWrite(change, guard)).toMatchObject({ summary: 'Change dates of eBay campaign "General rules"', changes: ['~ campaign 10001 end_time no end date → 2099-01-01T00:00:00Z'], budgetDeltas: [] });
    expect(api('POST')).toHaveLength(0);
    expect(await provider.applyWrite(change, guard)).toEqual({ applied: true, resourceIds: ['10001'] });
    expect(JSON.parse(String(api('POST')[0]!.init.body))).toEqual({ campaignName: 'General rules', startDate: '2026-01-01T00:00:00Z', endDate: '2099-01-01T00:00:00Z' });
  });
  it('removes the end by leaving it out, and says when eBay still lists the old one', async () => {
    const { provider, api } = fixture([campaignRoute({ ...general, endDate: '2099-01-01T00:00:00Z' }), update]);
    expect(await provider.applyWrite(op({ end_time: null }), guard)).toMatchObject({ applied: true, warnings: [expect.stringContaining('2099-01-01')] });
    expect(JSON.parse(String(api('POST')[0]!.init.body))).toEqual({ campaignName: 'General rules', startDate: '2026-01-01T00:00:00Z' });
  });
  it('keeps the end when only the start of a scheduled campaign moves', async () => {
    const scheduled = { ...general, campaignStatus: 'SCHEDULED', startDate: '2098-01-01T00:00:00Z', endDate: '2099-01-01T00:00:00Z' };
    const { provider, api } = fixture([campaignRoute(scheduled, { startDate: '2098-02-01T00:00:00Z' }), update]);
    expect(await provider.applyWrite(op({ start_time: '2098-02-01T00:00:00Z' }), guard)).toEqual({ applied: true, resourceIds: ['10001'] });
    expect(JSON.parse(String(api('POST')[0]!.init.body))).toMatchObject({ startDate: '2098-02-01T00:00:00Z', endDate: '2099-01-01T00:00:00Z' });
  });
  it('refuses what eBay refuses before anything is sent', async () => {
    const refuse = async (campaign: object, payload: Record<string, unknown>, reason: string) => {
      const { provider, api } = fixture([campaignRoute({ ...general, ...campaign })]);
      await expect(provider.previewWrite(op(payload), guard)).rejects.toThrow(reason); expect(api('POST')).toHaveLength(0);
    };
    await refuse({}, { start_time: '2098-01-01T00:00:00Z' }, 'only before a campaign has started');
    await refuse({}, { end_time: '2026-01-02T00:00:00Z' }, 'cannot be in the past');
    await refuse({ campaignStatus: 'ENDED' }, { end_time: '2099-01-01T00:00:00Z' }, 'no longer changes its dates');
    await refuse({ campaignStatus: 'ENDING_SOON' }, { end_time: null }, 'no longer changes its dates');
    await refuse({}, {}, 'Provide start_time or end_time');
  });
});
