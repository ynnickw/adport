import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, createContext, CredentialStore, DEFAULT_POLICY, PendingStore, PolicyEngine } from '@adport/core';
import { AmazonAdsClient, AMAZON_ENDPOINTS, buildAmazonAuthUrl, exchangeAmazonCode, parseAmazonJson } from '../src/client.js';
import { AmazonAdsProvider, reportRequest } from '../src/provider.js';
import { amazonTools } from '../src/tools.js';
import { amazonCredentialsFromData, createAmazonModule, parseAmazonRegions, resolveAmazonCredentials } from '../src/index.js';

// Request/response shapes verified 2026-12 against the official documentation:
// https://advertising.amazon.com/API/docs/en-us/guides/account-management/authorization/authorization-grants (LwA hosts, token form, invalid_grant),
// https://advertising.amazon.com/API/docs/en-us/guides/account-management/authorization/profiles (GET /v2/profiles, regional hosts),
// https://advertising.amazon.com/API/docs/en-us/sponsored-products/3-0/openapi/prod (vendor media types, list/nextToken, 207 bodies),
// https://advertising.amazon.com/API/docs/en-us/guides/reporting/v3/get-started (report create/poll/download),
// and the official Postman collection https://github.com/amzn/ads-advanced-tools-docs/tree/main/postman. IDs and data are synthetic.

const creds = { clientId: 'amzn1.application-oa2-client.test', clientSecret: 'client-secret', refreshToken: 'Atzr|refresh' };
const NA = AMAZON_ENDPOINTS.na.api, EU = AMAZON_ENDPOINTS.eu.api, FE = AMAZON_ENDPOINTS.fe.api;
// Profile IDs are int64 on the wire; this one exceeds Number.MAX_SAFE_INTEGER.
const EU_PROFILE = '4123456789012345678';
const usProfile = { profileId: 999999999, countryCode: 'US', currencyCode: 'USD', timezone: 'America/Los_Angeles', accountInfo: { marketplaceStringId: 'ATVPDKIKX0DER', id: 'A3SELLER', type: 'seller', name: 'Acme US' } };
const agencyProfile = { profileId: 777777777, countryCode: 'US', currencyCode: 'USD', timezone: 'America/Los_Angeles', accountInfo: { marketplaceStringId: 'ATVPDKIKX0DER', id: 'ENTITYDSP', type: 'agency', name: 'DSP only' } };
const deProfileText = `[{"profileId":${EU_PROFILE},"countryCode":"DE","currencyCode":"EUR","timezone":"Europe/Paris","accountInfo":{"marketplaceStringId":"A1PA6795UKMFR9","id":"ENTITY2DE","type":"vendor","name":"Acme DE","validPaymentMethod":true}}]`;
const jpProfile = { profileId: 555555555, countryCode: 'JP', currencyCode: 'JPY', timezone: 'Asia/Tokyo', accountInfo: { marketplaceStringId: 'A1VC38T7YXB528', id: 'A3JP', type: 'seller' } };
const campaign = { budget: { budget: 15, budgetType: 'DAILY' }, campaignId: '52978233888897', name: 'Spring launch', startDate: '2026-08-11', state: 'ENABLED', targetingType: 'MANUAL', dynamicBidding: { placementBidding: [], strategy: 'AUTO_FOR_SALES' } };
const keyword = { adGroupId: '220795965021387', bid: 0.5, campaignId: campaign.campaignId, keywordId: '88150926783794', keywordText: 'soap bar', matchType: 'EXACT', state: 'ENABLED' };
const keyword2 = { ...keyword, keywordId: '88150926783795', keywordText: 'bar soap', bid: undefined };
const S3 = 'https://offline-report-storage-us-east-1-prod.s3.amazonaws.com/report-1.json.gz?X-Amz-Signature=abc';
const reportId = '06ba6494-8568-4066-949f-abb6a91c0b9c';

type Reply = { status?: number; body?: unknown; text?: string; raw?: Uint8Array; headers?: Record<string, string> };
type Route = { method: string; url: string; reply: Reply | ((init: RequestInit) => Reply) };
function fixture(routes: Route[], token: Reply = { body: { access_token: 'Atza|access', token_type: 'bearer', expires_in: 3600, refresh_token: creds.refreshToken } }, extra: Partial<typeof creds> & { regions?: Array<'na' | 'eu' | 'fe'> } = {}) {
  const calls: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input), method = init.method ?? 'GET';
    calls.push({ url, method, headers: new Headers(init.headers), ...(typeof init.body === 'string' ? { body: init.body } : init.body ? { body: String(init.body) } : {}) });
    const route = Object.values(AMAZON_ENDPOINTS).some(endpoint => endpoint.token === url) ? { reply: token } : routes.find(r => r.method === method && r.url === url.split('?')[0] + (r.url.includes('?') ? '?' + url.split('?')[1] : ''));
    if (!route) throw new Error(`Unexpected fixture request: ${method} ${url}`);
    const reply = typeof route.reply === 'function' ? route.reply(init) : route.reply;
    const body = reply.raw ?? reply.text ?? (reply.body === undefined ? null : JSON.stringify(reply.body));
    return new Response(body, { status: reply.status ?? 200, headers: { 'content-type': 'application/json', ...reply.headers } });
  }) as unknown as typeof fetch;
  return { client: new AmazonAdsClient({ ...creds, ...extra }, fetchImpl), calls, fetchImpl };
}
const profileRoutes: Route[] = [
  { method: 'GET', url: `${NA}/v2/profiles`, reply: { body: [usProfile, agencyProfile] } },
  { method: 'GET', url: `${EU}/v2/profiles`, reply: { text: deProfileText } },
  { method: 'GET', url: `${FE}/v2/profiles`, reply: { body: [jpProfile] } },
];
function sequence(...replies: Reply[]) { let index = 0; return () => replies[Math.min(index++, replies.length - 1)]!; }
const noSleep = { sleep: async () => {}, reportWaitMs: 60_000 };
const guard = { forcePausedCreation: true };
const status = (value: string, extra: Record<string, unknown> = {}) => ({
  reportId, status: value, startDate: '2026-11-01', endDate: '2026-11-07', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
  configuration: { adProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spCampaigns', timeUnit: 'SUMMARY', groupBy: ['campaign'], columns: ['campaignId', 'purchases7d'], format: 'GZIP_JSON', filters: null },
  url: null, urlExpiresAt: null, failureReason: null, fileSize: null, ...extra,
});
const gz = (text: string) => new Uint8Array(gzipSync(Buffer.from(text)));
const testDirs: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); for (const dir of testDirs.splice(0)) await rm(dir, { recursive: true }); });

describe('Login with Amazon authorization', () => {
  it('builds regional consent URLs with the campaign-management scope and state', () => {
    for (const [region, host] of [['na', 'https://www.amazon.com/ap/oa'], ['eu', 'https://eu.account.amazon.com/ap/oa'], ['fe', 'https://apac.account.amazon.com/ap/oa']] as const) {
      const url = new URL(buildAmazonAuthUrl({ clientId: creds.clientId, redirectUri: 'https://example.test/callback', state: 'csrf', region }));
      expect(url.origin + url.pathname).toBe(host);
      expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: creds.clientId, scope: 'advertising::campaign_management', response_type: 'code', redirect_uri: 'https://example.test/callback', state: 'csrf' });
    }
  });

  it('exchanges codes at the regional token host with a form body', async () => {
    const { fetchImpl, calls } = fixture([]);
    await expect(exchangeAmazonCode({ ...creds, code: 'code', redirectUri: 'https://example.test/callback', region: 'eu' }, fetchImpl)).resolves.toBe(creds.refreshToken);
    expect(calls[0]!.url).toBe('https://api.amazon.co.uk/auth/o2/token');
    expect(calls[0]!.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(calls[0]!.body))).toEqual({ grant_type: 'authorization_code', code: 'code', redirect_uri: 'https://example.test/callback', client_id: creds.clientId, client_secret: 'client-secret' });
  });

  it('turns a revoked or expired grant into a clear reconnect error without leaking tokens', async () => {
    const revoked = { status: 400, body: { error: 'invalid_grant', error_description: 'The request has an invalid grant parameter : refresh_token. User may have revoked or didn\'t grant the permission.' } };
    const { client, calls } = fixture(profileRoutes, revoked);
    const error = await new AmazonAdsProvider(client).listAccounts().catch(error => error);
    expect(error).toMatchObject({ code: 'PROVIDER_ERROR', details: { provider_code: 'invalid_grant', reauthorize: true } });
    expect(error.message).toMatch(/revoked access.*Reconnect/);
    expect(JSON.stringify(error)).not.toContain('Atzr|');
    expect(Object.fromEntries(new URLSearchParams(calls[0]!.body))).toEqual({ grant_type: 'refresh_token', refresh_token: creds.refreshToken, client_id: creds.clientId, client_secret: 'client-secret' });
    expect(calls).toHaveLength(1);
  });

  it('refreshes once for concurrent calls, persists a rotated token and retries one 401', async () => {
    const persist = vi.fn();
    const { calls, fetchImpl } = fixture([{ method: 'GET', url: `${NA}/v2/profiles`, reply: sequence({ status: 401, body: { code: 'UNAUTHORIZED', message: 'Not authorized' } }, { body: [usProfile] }) }],
      { body: { access_token: 'Atza|access', expires_in: 3600, refresh_token: 'Atzr|rotated' } });
    const client = new AmazonAdsClient({ ...creds, regions: ['na'], onRefreshToken: persist }, fetchImpl);
    await expect(new AmazonAdsProvider(client).listAccounts()).resolves.toHaveLength(1);
    expect(persist).toHaveBeenCalledWith('Atzr|rotated');
    expect(calls.filter(call => call.url === AMAZON_ENDPOINTS.na.token)).toHaveLength(2);
    expect(calls.filter(call => call.url === `${NA}/v2/profiles`)).toHaveLength(2);
  });
});

describe('profiles, scoping and listing', () => {
  it('discovers seller and vendor profiles on every regional host and keeps int64 IDs exact', async () => {
    const { client, calls } = fixture(profileRoutes);
    const accounts = await new AmazonAdsProvider(client).listAccounts();
    expect(accounts).toEqual([
      { provider: 'amazon', id: '999999999', name: 'Acme US (US)', currency: 'USD', timezone: 'America/Los_Angeles' },
      { provider: 'amazon', id: EU_PROFILE, name: 'Acme DE (DE)', currency: 'EUR', timezone: 'Europe/Paris' },
      { provider: 'amazon', id: '555555555', name: 'A3JP (JP)', currency: 'JPY', timezone: 'Asia/Tokyo' },
    ]);
    const profileCall = calls.find(call => call.url === `${NA}/v2/profiles`)!;
    expect(profileCall.headers.get('Amazon-Advertising-API-ClientId')).toBe(creds.clientId);
    expect(profileCall.headers.get('Authorization')).toBe('Bearer Atza|access');
    expect(profileCall.headers.has('Amazon-Advertising-API-Scope')).toBe(false);
    expect(parseAmazonJson('{"campaignId":158410630682987,"cost":1.5}')).toEqual({ campaignId: '158410630682987', cost: 1.5 });
  });

  it('lists campaigns on the profile region with vendor media types and nextToken pagination', async () => {
    const pages = (init: RequestInit): Reply => JSON.parse(String(init.body)).nextToken === 'page-2'
      ? { body: { campaigns: [{ ...campaign, campaignId: '2', name: 'Second' }], totalResults: 2 } }
      : { body: { campaigns: [campaign], nextToken: 'page-2', totalResults: 2 } };
    const { client, calls } = fixture([...profileRoutes, { method: 'POST', url: `${EU}/sp/campaigns/list`, reply: pages }]);
    const provider = new AmazonAdsProvider(client);
    const result = await provider.listCampaigns({ account_id: EU_PROFILE, states: ['ENABLED'], limit: 500 });
    expect(result).toMatchObject({ account_id: EU_PROFILE, advertiser: 'Acme DE', marketplace: { country_code: 'DE', marketplace_id: 'A1PA6795UKMFR9', region: 'EU' }, currency: 'EUR', truncated: false });
    expect(result.campaigns.map(row => row.campaignId)).toEqual(['52978233888897', '2']);
    const lists = calls.filter(call => call.url === `${EU}/sp/campaigns/list`);
    expect(lists.map(call => JSON.parse(call.body!))).toEqual([{ stateFilter: { include: ['ENABLED'] } }, { stateFilter: { include: ['ENABLED'] }, nextToken: 'page-2' }]);
    for (const call of lists) {
      expect(call.method).toBe('POST');
      expect(call.headers.get('Amazon-Advertising-API-Scope')).toBe(EU_PROFILE);
      expect(call.headers.get('Content-Type')).toBe('application/vnd.spCampaign.v3+json');
      expect(call.headers.get('Accept')).toBe('application/vnd.spCampaign.v3+json');
    }
    expect(calls.some(call => call.url.startsWith(`${NA}/sp/`))).toBe(false);
    const truncated = await provider.listCampaigns({ account_id: EU_PROFILE, limit: 1 });
    expect(truncated).toMatchObject({ truncated: true, campaigns: [{ campaignId: '52978233888897' }] });
  });

  it('lists ad groups, product ads and keywords with documented filters and rejects unknown profiles', async () => {
    const { client, calls } = fixture([...profileRoutes,
      { method: 'POST', url: `${NA}/sp/adGroups/list`, reply: { body: { adGroups: [{ adGroupId: '1', campaignId: '2', defaultBid: 1, name: 'Group', state: 'ENABLED' }] } } },
      { method: 'POST', url: `${NA}/sp/productAds/list`, reply: { body: { productAds: [{ adGroupId: '1', adId: '3', asin: 'B0986YK83J', campaignId: '2', sku: 'a140aafa-1a23', state: 'ENABLED' }] } } },
      { method: 'POST', url: `${NA}/sp/keywords/list`, reply: { body: { keywords: [keyword] } } },
    ]);
    const provider = new AmazonAdsProvider(client);
    await expect(provider.listAdGroups({ account_id: '999999999', campaign_id: '2', limit: 10 })).resolves.toMatchObject({ ad_groups: [{ adGroupId: '1', defaultBid: 1 }] });
    await expect(provider.listProductAds({ account_id: '999999999', ad_group_id: '1', limit: 10 })).resolves.toMatchObject({ product_ads: [{ asin: 'B0986YK83J' }] });
    await expect(provider.listKeywords({ account_id: '999999999', campaign_id: '2', ad_group_id: '1', limit: 10 })).resolves.toMatchObject({ keywords: [{ keywordText: 'soap bar', bid: 0.5 }] });
    expect(calls.find(call => call.url.endsWith('/sp/adGroups/list'))!.headers.get('Content-Type')).toBe('application/vnd.spAdGroup.v3+json');
    expect(calls.find(call => call.url.endsWith('/sp/productAds/list'))!.headers.get('Accept')).toBe('application/vnd.spProductAd.v3+json');
    const keywordCall = calls.find(call => call.url.endsWith('/sp/keywords/list'))!;
    expect(keywordCall.headers.get('Content-Type')).toBe('application/vnd.spKeyword.v3+json');
    expect(JSON.parse(keywordCall.body!)).toEqual({ campaignIdFilter: { include: ['2'] }, adGroupIdFilter: { include: ['1'] } });
    await expect(provider.listKeywords({ account_id: '777777777', limit: 10 })).rejects.toThrow(/not a seller or vendor profile/);
  });
});

describe('reporting v3', () => {
  const reportRows = `[{"campaignId":158410630682987,"campaignName":"Spring launch","campaignStatus":"ENABLED","campaignBudgetCurrencyCode":"EUR","impressions":2216,"clicks":13,"cost":14.5,"purchases7d":2,"sales7d":59.98,"startDate":"2026-11-01","endDate":"2026-11-07"},
    {"campaignId":72320882861500,"campaignName":"No clicks","campaignStatus":"PAUSED","campaignBudgetCurrencyCode":"EUR","impressions":10,"clicks":0,"cost":0,"purchases7d":0,"sales7d":null,"startDate":"2026-11-01","endDate":"2026-11-07"}]`;

  it('creates a campaign report, polls, downloads gzipped JSON from S3 without credentials and normalizes it', async () => {
    const { client, calls } = fixture([...profileRoutes,
      { method: 'POST', url: `${EU}/reporting/reports`, reply: { body: status('PENDING') } },
      { method: 'GET', url: `${EU}/reporting/reports/${reportId}`, reply: sequence({ body: status('PROCESSING') }, { body: status('COMPLETED', { url: S3, fileSize: 120 }) }) },
      { method: 'GET', url: S3, reply: { raw: gz(reportRows), headers: { 'content-type': 'application/octet-stream' } } },
    ]);
    const report = await new AmazonAdsProvider(client, noSleep).report({ accountIds: [EU_PROFILE], level: 'campaign', metrics: ['spend', 'impressions', 'clicks', 'conversions', 'conversion_value', 'ctr', 'roas'], dateRange: { start: '2026-11-01', end: '2026-11-07' } });
    expect(report.rows).toEqual([
      { provider: 'amazon', accountId: EU_PROFILE, currency: 'EUR', entity: { level: 'campaign', id: '158410630682987', name: 'Spring launch', status: 'ENABLED' },
        metrics: { spend: 14.5, impressions: 2216, clicks: 13, conversions: 2, conversion_value: 59.98, ctr: 13 / 2216 * 100, roas: 59.98 / 14.5 } },
      // Zero stays zero; a null sales value is unavailable, and zero-denominator ratios are omitted.
      { provider: 'amazon', accountId: EU_PROFILE, currency: 'EUR', entity: { level: 'campaign', id: '72320882861500', name: 'No clicks', status: 'PAUSED' },
        metrics: { spend: 0, impressions: 10, clicks: 0, conversions: 0, ctr: 0 } },
    ]);
    const create = calls.find(call => call.method === 'POST' && call.url === `${EU}/reporting/reports`)!;
    expect(create.headers.get('Content-Type')).toBe('application/vnd.createasyncreportrequest.v3+json');
    expect(create.headers.get('Amazon-Advertising-API-Scope')).toBe(EU_PROFILE);
    expect(JSON.parse(create.body!)).toEqual({
      name: 'Adport spCampaigns 2026-11-01 to 2026-11-07', startDate: '2026-11-01', endDate: '2026-11-07',
      configuration: { adProduct: 'SPONSORED_PRODUCTS', groupBy: ['campaign'], reportTypeId: 'spCampaigns', timeUnit: 'SUMMARY', format: 'GZIP_JSON',
        columns: ['campaignId', 'campaignName', 'campaignStatus', 'impressions', 'clicks', 'cost', 'purchases7d', 'sales7d', 'campaignBudgetCurrencyCode', 'startDate', 'endDate'] },
    });
    expect(calls.find(call => call.method === 'GET' && call.url.includes('/reporting/reports/'))!.headers.get('Accept')).toBe('application/vnd.getasyncreportresponse.v3+json');
    const download = calls.find(call => call.url === S3)!;
    expect(download.headers.has('Authorization')).toBe(false);
    expect(download.headers.has('Amazon-Advertising-API-ClientId')).toBe(false);
  });

  it('builds the advertised-product report and maps ads to ASINs', async () => {
    expect(reportRequest('advertised_products', { start: '2026-11-01', end: '2026-11-02' }, 'DAILY', '14d').configuration).toEqual({
      adProduct: 'SPONSORED_PRODUCTS', groupBy: ['advertiser'], reportTypeId: 'spAdvertisedProduct', timeUnit: 'DAILY', format: 'GZIP_JSON',
      columns: ['campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'adId', 'advertisedAsin', 'advertisedSku', 'impressions', 'clicks', 'cost', 'purchases14d', 'sales14d', 'campaignBudgetCurrencyCode', 'date'],
    });
    expect(reportRequest('adGroups', { start: '2026-11-01', end: '2026-11-02' }, 'SUMMARY', '7d').configuration.groupBy).toEqual(['campaign', 'adGroup']);
    const rows = '[{"campaignId":1,"adGroupId":2,"adId":87094400667825,"advertisedAsin":"B0986YK83J","advertisedSku":"a140aafa-1a23","impressions":5,"clicks":1,"cost":0.8,"purchases7d":1,"sales7d":19.99,"campaignBudgetCurrencyCode":"USD"}]';
    const { client } = fixture([...profileRoutes,
      { method: 'POST', url: `${NA}/reporting/reports`, reply: { body: status('COMPLETED', { url: S3, configuration: { reportTypeId: 'spAdvertisedProduct', timeUnit: 'SUMMARY', groupBy: ['advertiser'] } }) } },
      { method: 'GET', url: S3, reply: { raw: gz(rows) } },
    ]);
    const report = await new AmazonAdsProvider(client, noSleep).report({ accountIds: ['999999999'], level: 'ad', metrics: ['spend', 'conversion_value'], dateRange: { start: '2026-11-01', end: '2026-11-07' } });
    expect(report.rows).toEqual([{ provider: 'amazon', accountId: '999999999', currency: 'USD',
      entity: { level: 'ad', id: '87094400667825', name: 'B0986YK83J (SKU a140aafa-1a23)', campaignId: '1' }, metrics: { spend: 0.8, conversion_value: 19.99 } }]);
  });

  it('treats an empty completed report as no activity and enforces the documented 31-day window', async () => {
    const { client, calls } = fixture([...profileRoutes,
      { method: 'POST', url: `${NA}/reporting/reports`, reply: { body: status('COMPLETED', { url: S3, fileSize: 22 }) } },
      { method: 'GET', url: S3, reply: { raw: gz('[]') } },
    ]);
    const provider = new AmazonAdsProvider(client, noSleep);
    const query = { accountIds: ['999999999'], metrics: ['spend', 'clicks', 'cpc'] as Array<'spend' | 'clicks' | 'cpc'>, dateRange: { start: '2026-11-01', end: '2026-11-07' } };
    await expect(provider.report({ ...query, level: 'campaign' })).resolves.toEqual({ rows: [] });
    await expect(provider.report({ ...query, level: 'account' })).resolves.toEqual({ rows: [
      { provider: 'amazon', accountId: '999999999', currency: 'USD', entity: { level: 'account', id: '999999999', name: 'Acme US (US)' }, metrics: { spend: 0, clicks: 0 } },
    ] });
    const before = calls.length;
    await expect(provider.report({ ...query, level: 'campaign', dateRange: { start: '2026-10-01', end: '2026-11-07' } })).rejects.toThrow(/at most 31 days/);
    expect(calls.length).toBe(before);
  });

  it('returns the report ID while Amazon is still generating, then resumes it', async () => {
    let done = false;
    const { client } = fixture([...profileRoutes,
      { method: 'POST', url: `${NA}/reporting/reports`, reply: { body: status('PENDING') } },
      { method: 'GET', url: `${NA}/reporting/reports/${reportId}`, reply: () => ({ body: done ? status('COMPLETED', { url: S3 }) : status('PROCESSING') }) },
      { method: 'GET', url: S3, reply: { raw: gz('[{"campaignId":1,"campaignName":"A","impressions":1,"clicks":1,"cost":2,"purchases7d":null,"sales7d":null,"startDate":"2026-11-01","endDate":"2026-11-07"}]') } },
    ]);
    const clock = { now: 0 };
    vi.spyOn(Date, 'now').mockImplementation(() => clock.now);
    const provider = new AmazonAdsProvider(client, { reportWaitMs: 10_000, sleep: async ms => { clock.now += ms; } });
    const input = { account_id: '999999999', report_type: 'campaigns' as const, start_date: '2026-11-01', end_date: '2026-11-07', time_unit: 'SUMMARY' as const, attribution_window: '7d' as const, limit: 100 };
    await expect(provider.nativeReport(input)).resolves.toMatchObject({ report_id: reportId, status: 'PROCESSING', rows: [], note: expect.stringMatching(/report_id/) });
    await expect(provider.report({ accountIds: ['999999999'], level: 'campaign', metrics: ['spend'], dateRange: { start: '2026-11-01', end: '2026-11-07' } }))
      .rejects.toMatchObject({ code: 'PROVIDER_ERROR', details: { report_id: reportId } });
    done = true;
    await expect(provider.nativeReport({ ...input, report_id: reportId })).resolves.toMatchObject({
      status: 'COMPLETED', currency: 'USD', attribution_window: '7d', marketplace: { country_code: 'US' },
      rows: [{ campaign_id: '1', impressions: 1, cost: 2, purchases: null, sales: null, currency: 'USD' }],
    });
    vi.restoreAllMocks();
  });

  it('resumes a duplicate (HTTP 425) request and surfaces failed reports', async () => {
    const { client } = fixture([...profileRoutes,
      { method: 'POST', url: `${NA}/reporting/reports`, reply: { status: 425, body: { code: '425', detail: `The Request is a duplicate of : ${reportId}` } } },
      { method: 'GET', url: `${NA}/reporting/reports/${reportId}`, reply: { body: status('FAILED', { failureReason: 'Internal error' }) } },
    ]);
    await expect(new AmazonAdsProvider(client, noSleep).report({ accountIds: ['999999999'], level: 'campaign', metrics: ['spend'], dateRange: { start: '2026-11-01', end: '2026-11-07' } }))
      .rejects.toThrow(/report generation failed: Internal error/);
  });
});

describe('guarded writes', () => {
  const campaignList = { method: 'POST', url: `${NA}/sp/campaigns/list`, reply: { body: { campaigns: [campaign] } } };
  async function runtime(routes: Route[], policy = DEFAULT_POLICY) {
    const dir = await mkdtemp(path.join(tmpdir(), 'adport-amazon-test-')); testDirs.push(dir);
    const { client, calls } = fixture([...profileRoutes, ...routes]);
    const provider = new AmazonAdsProvider(client);
    const audit = new AuditLog(path.join(dir, 'audit'));
    const engine = new PolicyEngine(policy, new PendingStore(path.join(dir, 'pending')), audit);
    const rt = await createContext({ engine, providerModules: [{ provider, tools: amazonTools(provider) }] });
    return { rt, calls, audit, provider };
  }

  it('previews a pause without mutating, then applies exactly the approved PUT through the shared tool', async () => {
    const { rt, calls, audit } = await runtime([campaignList, { method: 'PUT', url: `${NA}/sp/campaigns`, reply: { status: 207, body: { campaigns: { error: [], success: [{ campaign: { ...campaign, state: 'PAUSED' }, campaignId: campaign.campaignId, index: 0 }] } } } }]);
    const args = { provider: 'amazon', account_id: '999999999', campaign_id: campaign.campaignId, status: 'paused' };
    const preview = await rt.registry.call('campaign_set_status', args, rt.ctx) as { pending_operation_id: string; preview: { summary: string; notes: string[]; fieldChanges: unknown[] } };
    expect(preview.preview.summary).toBe('Pause Amazon Sponsored Products campaign "Spring launch"');
    expect(preview.preview.fieldChanges).toEqual([{ field: 'state', before: 'ENABLED', after: 'PAUSED' }]);
    expect(preview.preview.notes).toEqual(['Advertiser: Acme US (seller)', 'Marketplace: US (ATVPDKIKX0DER), NA API region', 'Profile: 999999999; amounts in USD']);
    expect(calls.some(call => call.method === 'PUT')).toBe(false);
    await rt.registry.call('campaign_set_status', { ...args, pending_operation_id: preview.pending_operation_id }, rt.ctx);
    const puts = calls.filter(call => call.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(JSON.parse(puts[0]!.body!)).toEqual({ campaigns: [{ campaignId: campaign.campaignId, state: 'PAUSED' }] });
    expect(puts[0]!.headers.get('Prefer')).toBe('return=representation');
    expect(puts[0]!.headers.get('Content-Type')).toBe('application/vnd.spCampaign.v3+json');
    expect(puts[0]!.headers.get('Amazon-Advertising-API-Scope')).toBe('999999999');
    expect((await audit.read()).map(entry => entry.event)).toEqual(expect.arrayContaining(['validated', 'applied']));
  });

  it('reports daily budget deltas in account-currency micros and enforces caps and protected accounts', async () => {
    const { rt, calls, audit, provider } = await runtime([campaignList, { method: 'PUT', url: `${NA}/sp/campaigns`, reply: { status: 207, body: { campaigns: { error: [], success: [{ campaign: { ...campaign, budget: { budget: 18, budgetType: 'DAILY' } }, campaignId: campaign.campaignId, index: 0 }] } } } }]);
    const args = { account_id: '999999999', campaign_id: campaign.campaignId, daily_budget: 18 };
    const preview = await rt.registry.call('amazon_set_budget', args, rt.ctx) as { pending_operation_id: string; preview: { budgetDeltas: unknown[] } };
    expect(preview.preview.budgetDeltas).toEqual([{ target: `campaign ${campaign.campaignId} daily budget`, currency: 'USD', fromMicros: 15_000_000, toMicros: 18_000_000 }]);
    await rt.registry.call('amazon_set_budget', { ...args, pending_operation_id: preview.pending_operation_id }, rt.ctx);
    expect(JSON.parse(calls.find(call => call.method === 'PUT')!.body!)).toEqual({ campaigns: [{ campaignId: campaign.campaignId, budget: { budget: 18, budgetType: 'DAILY' } }] });
    await expect(rt.registry.call('amazon_set_budget', { ...args, daily_budget: 30 }, rt.ctx)).rejects.toThrow('budget-delta cap');
    const blocked = new PolicyEngine({ ...DEFAULT_POLICY, protected_accounts: ['999999999'] }, new PendingStore(path.join(testDirs.at(-1)!, 'blocked')), audit);
    await expect(blocked.validate(provider, { provider: 'amazon', accountId: '999999999', tool: 'amazon_set_budget', kind: 'update', payload: { campaign_id: campaign.campaignId, daily_budget: 16 } })).rejects.toThrow('protected');
    await expect(provider.previewWrite({ provider: 'amazon', accountId: '555555555', tool: 'amazon_set_budget', kind: 'update', payload: { campaign_id: campaign.campaignId, daily_budget: 15.5 } }, guard)).rejects.toThrow(/at most 0 decimal/);
    expect((await audit.read()).map(entry => entry.event)).toEqual(expect.arrayContaining(['validated', 'applied', 'rejected']));
  });

  it('routes campaign_set_budget in whole units to the native daily budget tool', async () => {
    const { rt } = await runtime([campaignList]);
    const preview = await rt.registry.call('campaign_set_budget', { provider: 'amazon', account_id: '999999999', campaign_id: campaign.campaignId, daily_budget: 16.5 }, rt.ctx) as { preview: { budgetDeltas: Array<{ toMicros: number }> } };
    expect(preview.preview.budgetDeltas[0]!.toMicros).toBe(16_500_000);
    const listed = await rt.registry.call('campaigns_list', { provider: 'amazon', account_id: '999999999' }, rt.ctx);
    expect(listed).toEqual({ provider: 'amazon', account_id: '999999999', campaigns: [{ id: campaign.campaignId, name: 'Spring launch', status: 'ENABLED' }], truncated: false });
  });

  it('applies keyword bids and surfaces a partial 207 failure per keyword', async () => {
    const { rt, calls, audit } = await runtime([
      { method: 'POST', url: `${NA}/sp/keywords/list`, reply: { body: { keywords: [keyword, keyword2] } } },
      { method: 'PUT', url: `${NA}/sp/keywords`, reply: { status: 207, body: { keywords: {
        success: [{ index: 0, keyword: { ...keyword, bid: 0.55 }, keywordId: keyword.keywordId }],
        error: [{ index: 1, errors: [{ errorType: 'rangeError', errorValue: { rangeError: { reason: 'TOO_LOW', message: 'Bid is below the marketplace minimum' } } }] }],
      } } } },
    ]);
    const args = { account_id: '999999999', keywords: [{ keyword_id: keyword.keywordId, bid: 0.55 }, { keyword_id: keyword2.keywordId, bid: 0.01 }] };
    const preview = await rt.registry.call('amazon_set_keyword_bids', args, rt.ctx) as { pending_operation_id: string; preview: { budgetDeltas: unknown[]; fieldChanges: unknown[] } };
    expect(preview.preview.budgetDeltas).toEqual([
      { target: `keyword ${keyword.keywordId} bid`, currency: 'USD', fromMicros: 500_000, toMicros: 550_000 },
      { target: `keyword ${keyword2.keywordId} bid`, currency: 'USD', toMicros: 10_000 },
    ]);
    expect(preview.preview.fieldChanges).toEqual([
      { field: 'bid "soap bar" (EXACT)', before: '0.5 USD', after: '0.55 USD' },
      { field: 'bid "bar soap" (EXACT)', before: 'ad group default', after: '0.01 USD' },
    ]);
    expect(JSON.parse(calls.find(call => call.url.endsWith('/sp/keywords/list'))!.body!)).toEqual({ keywordIdFilter: { include: [keyword.keywordId, keyword2.keywordId] } });
    const applied = await rt.registry.call('amazon_set_keyword_bids', { ...args, pending_operation_id: preview.pending_operation_id }, rt.ctx) as { result: { resourceIds: string[]; warnings: string[]; details: unknown } };
    expect(applied.result.resourceIds).toEqual([keyword.keywordId]);
    expect(applied.result.warnings).toEqual(['1 of 2 keyword bid updates were rejected by Amazon (TOO_LOW); the others were applied.']);
    expect(applied.result.details).toEqual({ failed: [{ index: 1, id: keyword2.keywordId, reasons: ['TOO_LOW'], messages: ['Bid is below the marketplace minimum'] }] });
    const put = calls.find(call => call.method === 'PUT')!;
    expect(put.headers.get('Content-Type')).toBe('application/vnd.spKeyword.v3+json');
    expect(JSON.parse(put.body!)).toEqual({ keywords: [{ keywordId: keyword.keywordId, bid: 0.55 }, { keywordId: keyword2.keywordId, bid: 0.01 }] });
    expect((await audit.read()).find(entry => entry.event === 'applied')).toMatchObject({ details: { warnings: [expect.stringContaining('1 of 2')] } });
  });

  it('fails a fully rejected campaign update and refuses archived campaigns before any mutation', async () => {
    const { provider, calls } = await runtime([
      { method: 'POST', url: `${NA}/sp/campaigns/list`, reply: sequence({ body: { campaigns: [campaign] } }, { body: { campaigns: [{ ...campaign, state: 'ARCHIVED' }] } }) },
      { method: 'PUT', url: `${NA}/sp/campaigns`, reply: { status: 207, body: { campaigns: { success: [], error: [{ index: 0, errors: [{ errorType: 'entityStateError', errorValue: { entityStateError: { reason: 'INVALID_STATE_TRANSITION', message: 'Campaign cannot be paused' } } }] }] } } } },
    ]);
    const op = { provider: 'amazon', accountId: '999999999', tool: 'amazon_set_campaign_status', kind: 'update' as const, payload: { campaign_id: campaign.campaignId, status: 'PAUSED' } };
    await expect(provider.applyWrite(op, guard)).rejects.toMatchObject({ code: 'PROVIDER_ERROR', message: expect.stringContaining('INVALID_STATE_TRANSITION'), details: { resource_ids: [campaign.campaignId] } });
    await expect(provider.previewWrite(op, guard)).rejects.toThrow(/ARCHIVED cannot be changed/);
    expect(calls.filter(call => call.method === 'PUT')).toHaveLength(1);
    await expect(provider.previewWrite({ ...op, tool: 'amazon_create_campaign', kind: 'create' }, guard)).rejects.toThrow(/unsupported write/);
  });

  it('declares the pause action used by the recommendation harness', () => {
    const { client } = fixture([]);
    expect(new AmazonAdsProvider(client).standardActions().pauseCampaign!('999999999', '1')).toEqual({ tool: 'amazon_set_campaign_status', input: { account_id: '999999999', campaign_id: '1', status: 'PAUSED' } });
  });
});

describe('credentials', () => {
  it('loads store-backed credentials, persists rotation and parses regions', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'adport-amazon-store-')); testDirs.push(dir);
    const store = new CredentialStore(dir);
    vi.stubEnv('AMAZON_ADS_CLIENT_ID', ''); vi.stubEnv('AMAZON_ADS_CLIENT_SECRET', ''); vi.stubEnv('AMAZON_ADS_REFRESH_TOKEN', '');
    expect(await createAmazonModule(store)).toBeUndefined();
    await store.set({ provider: 'amazon', source: 'byo', data: { client_id: 'id', client_secret: 'secret', refresh_token: 'Atzr|r', token_region: 'eu', regions: 'eu,fe' } });
    const module = await createAmazonModule(store);
    expect(module?.tools.map(tool => tool.name)).toEqual(['amazon_list_campaigns', 'amazon_ad_groups', 'amazon_ads', 'amazon_keywords', 'amazon_report', 'amazon_set_campaign_status', 'amazon_set_budget', 'amazon_set_keyword_bids']);
    const credentials = await resolveAmazonCredentials(store);
    expect(credentials).toMatchObject({ tokenRegion: 'eu', regions: ['eu', 'fe'] });
    await credentials!.onRefreshToken!('Atzr|rotated');
    expect((await store.get('amazon'))?.data.refresh_token).toBe('Atzr|rotated');
    expect(amazonCredentialsFromData({ client_id: 'id', client_secret: '', refresh_token: 'r' })).toBeUndefined();
    expect(() => parseAmazonRegions('na,mars')).toThrow(/subset/);
  });
});
