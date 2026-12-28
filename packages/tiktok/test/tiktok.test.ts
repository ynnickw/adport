import { describe, expect, it, vi } from 'vitest';
import { AdportError, providerFailure } from '@adport/core';
import { fakeFetch } from '../../core/test/fixtures/fake-fetch.js';
import { TikTokClient } from '../src/client.js';
import { TikTokAdsProvider } from '../src/provider.js';
import { tiktokTools } from '../src/tools.js';

const CREDS = { accessToken: 'tt-access-token', appId: 'app-1', secret: 'secret-1' };
const APP = { appId: 'app-1', secret: 'secret-1' };

// Envelope + payload shapes below mirror the official Business API v1.3 docs
// (business-api.tiktok.com portal, fetched 2026-08-07), including string metric
// values and errors as HTTP 200 with non-zero code.

const advertiserGetReply = {
  message: 'OK',
  code: 0,
  data: { list: [{ advertiser_id: '7000000001', advertiser_name: 'Acme TikTok' }] },
  request_id: '202003100820230101890492231E063EE3',
};

const advertiserInfoReply = {
  code: 0,
  message: 'OK',
  request_id: 'req-1',
  data: {
    list: [
      {
        advertiser_id: '7000000001',
        name: 'Acme TikTok',
        currency: 'EUR',
        status: 'STATUS_ENABLE',
        timezone: 'Etc/GMT+8',
      },
    ],
  },
};

const campaignGetReply = {
  code: 0,
  message: 'OK',
  request_id: 'req-2',
  data: {
    list: [
      {
        campaign_id: '1700000000000001',
        campaign_name: 'Prospecting DE',
        operation_status: 'ENABLE',
        secondary_status: 'CAMPAIGN_STATUS_ENABLE',
        budget: 100.0,
        budget_mode: 'BUDGET_MODE_DAY',
        objective_type: 'TRAFFIC',
        campaign_type: 'REGULAR_CAMPAIGN',
      },
    ],
    page_info: { page: 1, page_size: 10, total_page: 1, total_number: 1 },
  },
};

describe('TikTokClient', () => {
  it.each(['pixel/list', 'pixel/event/stats'])('explains denied %s reads without retrying or claiming the app permission is approved', async path => {
    const { impl, calls } = fakeFetch([{ match: () => true, reply: { code: 40001, message: 'No permission', request_id: 'pixel-qa' } }]);
    await expect(new TikTokClient(CREDS, impl).get(path, { advertiser_id: '1' })).rejects.toThrow(/Pixel\/measurement permission.*reconnect TikTok.*cannot add an unapproved/s);
    expect(calls).toHaveLength(1);
    await expect(new TikTokClient(CREDS, impl).get('campaign/get', { advertiser_id: '1' })).rejects.not.toThrow(/Pixel access/);
    expect(calls).toHaveLength(2);
  });
  it.each(['identity/get', '/identity/info/'])('explains denied %s reads and keeps TikTok’s own reason', async path => {
    const { impl, calls } = fakeFetch([{ match: () => true, reply: { code: 40001, message: 'No permission for identities', request_id: 'identity-qa' } }]);
    await expect(new TikTokClient(CREDS, impl).get(path, { advertiser_id: '1' })).rejects.toThrow(/No permission for identities.*permission to read identities.*reconnect TikTok.*cannot add an unapproved.*identity-qa/s);
    expect(calls).toHaveLength(1);
  });
  // Permission names as shown for the app in TikTok's developer portal on 2026-12-23.
  it.each([
    ['get', 'file/video/suggestcover', /own cover in image_ids.*“Generate thumbnails for videos”/s],
    ['get', 'file/music/get', /music_id.*“Read music library”/s],
    ['get', 'creative/cta/recommend', /lead ads.*“CTA recommendation”/s],
    ['post', 'creative/portfolio/create', /lead ads.*“CTA recommendation”/s],
    ['get', 'optimizer/rule/list', /permission for this feature/],
  ] as const)('names the missing permission when TikTok denies %s %s', async (method, path, hint) => {
    const { impl, calls } = fakeFetch([{ match: () => true, reply: { code: 40001, message: `No permission: advertiser does not grant you /${path}/ permission`, request_id: 'creative-qa' } }]);
    const error = await new TikTokClient(CREDS, impl)[method]<unknown>(path, { advertiser_id: '1' }).catch(String);
    expect(error).toMatch(hint);expect(error).toMatch(/does not grant you.*reconnect TikTok.*cannot add an unapproved.*creative-qa/s);
    expect(calls).toHaveLength(1);
  });
  it('sends the Access-Token header, keeps the trailing slash, and JSON-encodes array params', async () => {
    const { impl, calls } = fakeFetch([{ match: (url) => url.includes('/advertiser/info/'), reply: advertiserInfoReply }]);
    const client = new TikTokClient(CREDS, impl);
    await client.get('advertiser/info', { advertiser_ids: ['7000000001'], fields: ['name', 'currency'] });
    const call = calls[0]!;
    expect(call.url).toContain('https://business-api.tiktok.com/open_api/v1.3/advertiser/info/?');
    expect(decodeURIComponent(call.url)).toContain('advertiser_ids=["7000000001"]');
    expect((call.init.headers as Record<string, string>)['Access-Token']).toBe('tt-access-token');
  });

  it('uses the sandbox base URL when sandbox is set', async () => {
    const { impl, calls } = fakeFetch([{ match: () => true, reply: { code: 0, message: 'OK', data: {} } }]);
    const client = new TikTokClient({ ...CREDS, sandbox: true }, impl);
    await client.get('campaign/get', { advertiser_id: '1' });
    expect(calls[0]!.url).toContain('https://sandbox-ads.tiktok.com/open_api/v1.3/campaign/get/');
  });

  it('treats HTTP 200 with non-zero code as an error, with hints for 40105', async () => {
    const { impl } = fakeFetch([
      {
        match: () => true,
        reply: { code: 40105, message: 'Access token is incorrect or has been revoked.', request_id: 'rq', data: {} },
      },
    ]);
    const client = new TikTokClient(CREDS, impl);
    await expect(client.get('campaign/get', {})).rejects.toThrow(/40105.*adport connect tiktok/s);
  });

  it.each([
    ['a lost connection', () => Promise.reject(new TypeError('fetch failed'))],
    ['a timeout', () => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))],
    ['a web page instead of data', () => Promise.resolve(new Response('<html>PRIVATE</html>'))],
    ['a connection lost in the middle of the answer', () => Promise.resolve(new Response(new ReadableStream({ start: controller => controller.error(new TypeError('terminated')) })))],
  ] as Array<[string, typeof fetch]>)('reports %s as a missing answer, and leaves a change to the policy engine', async (_name, impl) => {
    const client = new TikTokClient(CREDS, impl), error = await client.get('campaign/get').catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'PROVIDER_ERROR', message: expect.stringMatching(/^TikTok did not answer.*Try again in a few minutes\.$/), details: undefined });
    expect(providerFailure(error)).toBe('temporary');
    // TikTok searches targeting options with POST.
    await expect(client.post('tool/targeting/search', {})).rejects.toThrow('Try again in a few minutes');
    await expect(client.post('campaign/update', {})).rejects.not.toBeInstanceOf(AdportError);
  });

  it('gives a file upload more time than other requests', async () => {
    const { impl } = fakeFetch([{ match: () => true, reply: { code: 0, message: 'OK', data: {} } }]), client = new TikTokClient(CREDS, impl), timeout = vi.spyOn(AbortSignal, 'timeout');
    await client.get('campaign/get'); await client.post('campaign/update', {}); await client.postMultipart('file/video/ad/upload', new FormData());
    expect(timeout.mock.calls).toEqual([[30_000], [30_000], [240_000]]);
    timeout.mockRestore();
  });
});

describe('TikTokAdsProvider reads', () => {
  it('lists accounts by combining oauth2/advertiser/get with advertiser/info', async () => {
    const { impl, calls } = fakeFetch([
      { match: (url) => url.includes('/oauth2/advertiser/get/'), reply: advertiserGetReply },
      { match: (url) => url.includes('/advertiser/info/'), reply: advertiserInfoReply },
    ]);
    const provider = new TikTokAdsProvider(new TikTokClient(CREDS, impl), APP);
    const accounts = await provider.listAccounts();
    // TikTok returns only the requested fields, so without the ID no row can be matched.
    expect(JSON.parse(new URL(calls.at(-1)!.url).searchParams.get('fields')!)).toContain('advertiser_id');
    expect(accounts).toEqual([
      { provider: 'tiktok', id: '7000000001', name: 'Acme TikTok', currency: 'EUR', status: 'ENABLE', timezone: 'Etc/GMT+8' },
    ]);
    // Hosted projects keep their own account list and only ask for these details.
    await expect(provider.accountMetadata('7000000001')).resolves.toEqual({ currency: 'EUR', timezone: 'Etc/GMT+8' });
    await expect(provider.accountMetadata('7000000002')).resolves.toEqual({});
  });

  // advertiser/info takes up to 100 IDs, v1.3 reference read 2026-12-28.
  it('reads the details of more than 100 accounts in several requests', async () => {
    const ids = Array.from({ length: 101 }, (_, index) => String(7000000001 + index)), asked: string[][] = [];
    const provider = new TikTokAdsProvider(new TikTokClient(CREDS, (async (raw: string | URL) => {
      const url = new URL(String(raw));
      if (url.pathname.endsWith('/oauth2/advertiser/get/')) return Response.json({ code: 0, data: { list: ids.map(advertiser_id => ({ advertiser_id })) } });
      asked.push(JSON.parse(url.searchParams.get('advertiser_ids')!) as string[]);
      return Response.json({ code: 0, data: { list: asked.at(-1)!.map(advertiser_id => ({ advertiser_id, name: 'Shop', currency: 'EUR' })) } });
    }) as typeof fetch), APP);
    const accounts = await provider.listAccounts();
    expect(asked).toEqual([ids.slice(0, 100), ids.slice(100)]);
    expect(accounts.map(account => [account.id, account.currency])).toEqual(ids.map(id => [id, 'EUR']));
  });

  it('normalizes string metrics from report/integrated including purchase-value mapping', async () => {
    const { impl, calls } = fakeFetch([
      { match: (url) => url.includes('/campaign/get/'), reply: campaignGetReply },
      {
        match: (url) => url.includes('/report/integrated/get/'),
        reply: {
          code: 0,
          message: 'OK',
          request_id: 'req-3',
          data: {
            page_info: { page: 1, page_size: 200, total_page: 1, total_number: 1 },
            list: [
              {
                dimensions: { campaign_id: '1700000000000001' },
                metrics: {
                  campaign_name: 'Prospecting DE',
                  spend: '14.68',
                  impressions: '1079',
                  clicks: '52',
                  conversion: '4',
                  complete_payment_roas: '2.1',
                  total_complete_payment_rate: '30.83',
                },
              },
            ],
          },
        },
      },
    ]);
    const provider = new TikTokAdsProvider(new TikTokClient(CREDS, impl), APP);
    const report = await provider.report({
      accountIds: ['7000000001'],
      level: 'campaign',
      metrics: ['spend', 'clicks', 'conversions', 'conversion_value', 'roas'],
      dateRange: { start: '2026-07-29', end: '2026-08-04' },
    });
    const row = report.rows[0]!;
    expect(row.entity).toEqual({ level: 'campaign', id: '1700000000000001', name: 'Prospecting DE', status: 'ENABLE' });
    expect(row.metrics).toEqual({ spend: 14.68, clicks: 52, conversions: 4, conversion_value: 30.83, roas: 2.1 });
    const url = decodeURIComponent(calls[0]!.url);
    expect(url).toContain('data_level=AUCTION_CAMPAIGN');
    expect(url).toContain('start_date=2026-07-29');
    expect(url).toContain('"campaign_name"');
  });

  /** Answers any list endpoint with the requested page of `total` rows, in the documented page_info shape. */
  const pages = (total: number) => {
    const calls: URL[] = [];
    const impl = (async (raw: string | URL | Request) => {
      const url = new URL(String(raw)), page = Number(url.searchParams.get('page')), size = Number(url.searchParams.get('page_size'));
      calls.push(url);
      const ids = Array.from({ length: Math.max(0, Math.min(size, total - (page - 1) * size)) }, (_, index) => String((page - 1) * size + index + 1));
      const list = ids.map((id) => url.pathname.includes('campaign/get') ? { campaign_id: id, campaign_name: id } : { dimensions: { campaign_id: id, adgroup_id: id, ad_id: id }, metrics: { spend: '1' } });
      return Response.json({ code: 0, message: 'OK', data: { list, page_info: { page, page_size: size, total_number: total, total_page: Math.ceil(total / size) } } });
    }) as typeof fetch;
    return { calls, provider: new TikTokAdsProvider(new TikTokClient(CREDS, impl), APP) };
  };
  const query = { accountIds: ['1'], metrics: ['spend' as const], dateRange: { start: '2026-07-29', end: '2026-08-04' } };

  it.each([
    { total: 1500, limit: 1200, rows: 1200, reads: 2, truncated: true },
    { total: 1500, limit: 2000, rows: 1500, reads: 2, truncated: undefined },
    { total: 100, limit: 100, rows: 100, reads: 1, truncated: undefined },
    { total: 101, limit: 100, rows: 100, reads: 1, truncated: true },
  ])('reads $reads pages for $total rows and limit $limit', async ({ total, limit, rows, reads, truncated }) => {
    const { calls, provider } = pages(total);
    const report = await provider.report({ ...query, level: 'ad', limit });
    expect([report.rows.length, calls.length, report.truncated]).toEqual([rows, reads, truncated]);
  });

  // "Get campaigns", v1.3, read 2026-12-28: "Deleted data are by default not queried", for every campaign type.
  it('marks a campaign as deleted when TikTok no longer lists it', async () => {
    const { impl } = fakeFetch([
      { match: (url) => url.includes('/campaign/get/'), reply: { code: 0, message: 'OK', data: { list: [] } } },
      { match: (url) => url.includes('/report/integrated/get/'), reply: { code: 0, message: 'OK', data: { list: [{ dimensions: { campaign_id: '5' }, metrics: { campaign_name: 'Old', spend: '9' } }] } } },
    ]);
    const report = await new TikTokAdsProvider(new TikTokClient(CREDS, impl), APP).report({ ...query, level: 'campaign' });
    expect(report.rows[0]!.entity).toEqual({ level: 'campaign', id: '5', name: 'Old', status: 'DELETED' });
  });

  // "Supported filters", v1.3, read 2026-12-28: without a status filter only items that still exist are returned.
  it.each([['campaign', 'campaign_id', undefined], ['ad_group', 'adgroup_id', 'adgroup_ids'], ['ad', 'ad_id', 'ad_ids']] as const)('leaves out deleted items without results at level %s', async (level, dimension, idFilter) => {
    const row = (id: string, spend: string) => ({ dimensions: { [dimension]: id }, metrics: { spend, impressions: '0' } });
    const { impl, calls } = fakeFetch([
      { match: (url) => url.includes('/campaign/get/'), reply: { code: 0, message: 'OK', data: { list: [{ campaign_id: 'paused', operation_status: 'DISABLE' }] } } },
      { match: (url) => new URL(url).searchParams.get('filtering')!.includes('_ids'), reply: { code: 0, message: 'OK', data: { list: [row('paused', '0')] } } },
      { match: () => true, reply: { code: 0, message: 'OK', data: { list: [row('spent', '9'), row('paused', '0'), row('deleted', '0')] } } },
    ]);
    const report = await new TikTokAdsProvider(new TikTokClient(CREDS, impl), APP).report({ ...query, level });
    expect(report.rows.map(({ entity }) => entity.id)).toEqual(['spent', 'paused']);
    if (idFilter) expect(JSON.parse(new URL(calls.at(-1)!.url).searchParams.get('filtering')!)).toEqual([{ field_name: idFilter, filter_type: 'IN', filter_value: '["paused","deleted"]' }]);
  });

  // "Run a synchronous report", v1.3, read 2026-12-28: the status filters default to STATUS_NOT_DELETE.
  it.each([['campaign', 'AUCTION_CAMPAIGN', 'campaign_status'], ['ad_group', 'AUCTION_ADGROUP', 'adgroup_status'], ['ad', 'AUCTION_AD', 'ad_status'], ['account', 'AUCTION_ADVERTISER', undefined]] as const)('asks for deleted items at level %s', async (level, data_level, field) => {
    const { calls, provider } = pages(1), filter = field ? [{ field_name: field, filter_type: 'IN', filter_value: '["STATUS_ALL"]' }] : null;
    await provider.report({ ...query, level });
    expect(JSON.parse(calls[0]!.searchParams.get('filtering') ?? 'null')).toEqual(filter);
    await provider.rawReport({ account_id: '1', data_level, dimensions: ['campaign_id'], metrics: ['spend'], start_date: '2026-07-29', end_date: '2026-08-04', page: 1, page_size: 10 });
    expect(JSON.parse(calls.at(-1)!.searchParams.get('filtering') ?? 'null')).toEqual(filter);
  });

  it.each([['tiktok_campaigns', 'campaigns', {}], ['tiktok_report', 'rows', { start_date: '2026-07-29', end_date: '2026-08-04' }]])('%s returns further pages and says when there are more', async (name, collection, extra) => {
    const { provider } = pages(250), tool = tiktokTools(provider).find((item) => item.name === name)!;
    const run = async (page: number) => await tool.handler(tool.input.parse({ account_id: '1', page, page_size: 200, ...extra }) as never, {} as never) as Record<string, unknown>;
    const first = await run(1), second = await run(2);
    expect(first).toMatchObject({ truncated: true, page_info: { total_number: 250 } });
    expect(second.truncated).toBe(false);
    expect([first[collection], second[collection]].map((rows) => (rows as object[]).length)).toEqual([200, 50]);
  });

  it('calls arbitrary v1.3 GET endpoints with forced advertiser scope', async () => {
    const { impl, calls } = fakeFetch([
      { match: (url) => url.includes('/adgroup/get/'), reply: { code: 0, message: 'OK', data: { list: [] } } },
    ]);
    const provider = new TikTokAdsProvider(new TikTokClient(CREDS, impl), APP);
    await provider.apiRead({ account_id: '7000000001', path: 'adgroup/get', params: { page_size: 10 } });
    expect(decodeURIComponent(calls[0]!.url)).toContain('advertiser_id=7000000001');
  });

  it('trims surrounding slashes from native paths and rejects long slash runs in linear time', async () => {
    const { impl, calls } = fakeFetch([
      { match: (url) => url.includes('/adgroup/get/'), reply: { code: 0, message: 'OK', data: { list: [] } } },
    ]);
    const provider = new TikTokAdsProvider(new TikTokClient(CREDS, impl), APP);
    await provider.apiRead({ account_id: '7000000001', path: '///adgroup/get///' });
    expect(new URL(calls[0]!.url).pathname).toBe('/open_api/v1.3/adgroup/get/');
    const started = performance.now();
    await expect(provider.apiRead({ account_id: '7000000001', path: `a${'/'.repeat(100_000)}a` })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(calls).toHaveLength(1);
  });
});

describe('TikTokAdsProvider writes', () => {
  it('updates status via campaign/status/update with string campaign_ids', async () => {
    const { impl, calls } = fakeFetch([
      { match: (url) => url.includes('/campaign/get/'), reply: campaignGetReply },
      {
        match: (url) => url.includes('/campaign/status/update/'),
        reply: { code: 0, message: 'OK', request_id: 'r', data: { status: 'DISABLE', campaign_ids: ['1700000000000001'] } },
      },
    ]);
    const provider = new TikTokAdsProvider(new TikTokClient(CREDS, impl), APP);
    const result = await provider.applyWrite(
      {
        tool: 'tiktok_set_campaign_status',
        provider: 'tiktok',
        accountId: '7000000001',
        kind: 'update',
        payload: { campaign_ids: ['1700000000000001'], operation_status: 'DISABLE' },
      },
      { forcePausedCreation: true },
    );
    expect(result.resourceIds).toEqual(['1700000000000001']);
    const statusCall = calls.find((c) => c.url.includes('/campaign/status/update/'))!;
    const body = JSON.parse(String(statusCall.init.body)) as Record<string, unknown>;
    expect(body.operation_status).toBe('DISABLE');
    expect(body.campaign_ids).toEqual(['1700000000000001']);
  });

  it('gives budgets with cents to the policy in whole micros', async () => {
    const { impl } = fakeFetch([{ match: (url) => url.includes('/campaign/get/'), reply: campaignGetReply }]);
    const provider = new TikTokAdsProvider(new TikTokClient(CREDS, impl), APP), op = { provider: 'tiktok', accountId: '7000000001' };
    const update = await provider.previewWrite({ ...op, tool: 'tiktok_set_budget', kind: 'update', payload: { campaign_id: '1700000000000001', budget: 16.1 } }, { forcePausedCreation: true });
    expect(update.budgetDeltas[0]).toMatchObject({ fromMicros: 100_000_000, toMicros: 16_100_000 });
    const create = await provider.previewWrite({ ...op, tool: 'tiktok_create_campaign', kind: 'create', payload: { campaign_name: 'New', objective_type: 'TRAFFIC', budget_mode: 'BUDGET_MODE_DAY', budget: 16.1 } }, { forcePausedCreation: true });
    expect(create.budgetDeltas[0]!.toMicros).toBe(16_100_000);
  });

  it('exposes pauseCampaign as a standard action for the audit harness', () => {
    const provider = new TikTokAdsProvider(new TikTokClient(CREDS), APP);
    const action = provider.standardActions().pauseCampaign!('7000000001', '17');
    expect(action.tool).toBe('tiktok_set_campaign_status');
    expect(action.input).toEqual({ account_id: '7000000001', campaign_ids: ['17'], operation_status: 'DISABLE' });
  });

  it('guards generic creates, forces advertiser/status, and checks budgets', async () => {
    const { impl, calls } = fakeFetch([
      { match: (url) => url.includes('/campaign/create/'), reply: { code: 0, message: 'OK', data: { campaign_id: '9' } } },
    ]);
    const provider = new TikTokAdsProvider(new TikTokClient(CREDS, impl), APP);
    const op = {
      tool: 'tiktok_api_create', provider: 'tiktok', accountId: '7000000001', kind: 'create' as const,
      payload: { path: 'campaign/create', body: { campaign_name: 'Native', operation_status: 'ENABLE', budget: 75, budget_optimize_on: true } },
    };
    const preview = await provider.previewWrite(op, { forcePausedCreation: true });
    expect(preview.coercions).toHaveLength(1);
    expect(preview.budgetDeltas).toEqual([{ target: 'body.budget', toMicros: 75_000_000 }]);
    expect(calls).toHaveLength(0);
    await provider.applyWrite(op, { forcePausedCreation: true });
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({ advertiser_id: '7000000001', operation_status: 'DISABLE' });
  });

  it.each([['tiktok_api_create', 'create', 'catalog/set/create'], ['tiktok_api_update', 'update', '/catalog/update/']] as const)('refuses catalog changes through %s, which knows nothing about catalog access', async (tool, kind, path) => {
    const request = vi.fn(), provider = new TikTokAdsProvider(new TikTokClient(CREDS, request as unknown as typeof fetch), APP), op = { tool, provider: 'tiktok', accountId: '7000000001', kind, payload: { path, body: { bc_id: '1', catalog_id: '2' } } };
    await expect(provider.previewWrite(op, { forcePausedCreation: true })).rejects.toThrow('catalog changes need the catalog tools');
    await expect(provider.applyWrite(op, { forcePausedCreation: true })).rejects.toThrow('catalog changes need the catalog tools');
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects mismatched generic mutation kinds and budget updates', async () => {
    const provider = new TikTokAdsProvider(new TikTokClient(CREDS, vi.fn() as unknown as typeof fetch), APP);
    await expect(provider.previewWrite({
      tool: 'tiktok_api_update', provider: 'tiktok', accountId: '7000000001', kind: 'update',
      payload: { path: 'campaign/create', body: { name: 'wrong endpoint' } },
    }, { forcePausedCreation: true })).rejects.toThrow('requires an endpoint ending in /update');
    await expect(provider.previewWrite({
      tool: 'tiktok_api_update', provider: 'tiktok', accountId: '7000000001', kind: 'update',
      payload: { path: 'adgroup/update', body: { budget: 999 } },
    }, { forcePausedCreation: true })).rejects.toThrow('budget updates require a typed budget tool');
  });
});
