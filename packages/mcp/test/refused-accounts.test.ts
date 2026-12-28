import type { MetricName } from '@adport/core';
import { EbayClient } from '@adport/provider-ebay';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { providerModules } from './provider-fixtures.js';

const DAY = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const [year, month, day] = DAY.split('-').map(Number);
const METRICS: MetricName[] = ['spend', 'impressions', 'clicks', 'conversions', 'conversion_value', 'ctr', 'cpc', 'cpm', 'cpa', 'roas'];
const RATIOS: MetricName[] = ['ctr', 'cpc', 'cpm', 'cpa', 'roas'];
// A zip file with one account total of 0 for each metric.
const MICROSOFT_REPORT = 'UEsDBBQAAAAAAABAIVweydoRRAAAAEQAAAAFAAAAci5jc3ZDYW1wYWlnbklkLFNwZW5kLEltcHJlc3Npb25zLENsaWNrcyxDb252ZXJzaW9ucyxSZXZlbnVlCjEsMCwwLDAsMCwwClBLAQIUABQAAAAAAABAIVweydoRRAAAAEQAAAAFAAAAAAAAAAAAAAAAAAAAAAByLmNzdlBLBQYAAAAAAQABADMAAABnAAAAAAA=';

type Ids = [readable: string, refused: string];
const IDS: Ids = ['1000000001', '2000000002'];
/** A platform's answers for an account without delivery. `path` is the URL path, `id` the readable account. */
type Platform = { ids?: Ids; reply: (path: string, id: string, url: URL) => unknown; refusal?: () => Response };
const PLATFORMS: Record<string, Platform> = {
  google: { reply: (_path, id) => ({ results: [{ customer: { id }, metrics: {} }] }) },
  meta: { reply: (_path, id) => ({ data: [{ account_id: id, spend: '0', impressions: '0', clicks: '0' }] }) },
  tiktok: {
    reply: (_path, id) => ({ code: 0, data: { list: [{ dimensions: { advertiser_id: id }, metrics: { spend: '0', impressions: '0', clicks: '0', conversion: '0' } }], page_info: { total_page: 1 } } }),
    refusal: () => Response.json({ code: 40001, message: 'No permission' }),
  },
  apple: { reply: path => path.endsWith('/campaigns/query') && !path.includes('reports') ? { result: [] } : { result: { rows: [{ totalMetrics: { localSpend: { amount: '0', currency: 'EUR' }, impressions: 0, taps: 0, totalInstalls: 0 } }] }, pagination: { totalCount: 1 } } },
  microsoft: {
    reply: (path, id) => path === '/report.zip' ? new Response(Buffer.from(MICROSOFT_REPORT, 'base64')) : {
      User: { Id: '1' }, Accounts: [{ Id: id, ParentCustomerId: '7' }], ReportRequestId: 'report-1',
      ReportRequestStatus: { Status: 'Success', ReportDownloadUrl: 'https://download.example/report.zip' },
    },
    // ReportingServiceAccountNotAuthorized, "Reporting service error codes" in the Microsoft Advertising docs.
    refusal: () => Response.json({ OperationErrors: [{ Code: 2003, ErrorCode: 'ReportingServiceAccountNotAuthorized', Message: 'The account is not authorized.' }] }, { status: 400 }),
  },
  linkedin: {
    reply: (path, id) => path.endsWith('/adAnalytics')
      ? { elements: [{ pivotValues: [`urn:li:sponsoredAccount:${id}`], dateRange: { start: { year, month, day }, end: { year, month, day } }, costInLocalCurrency: '0', impressions: 0, clicks: 0, externalWebsiteConversions: 0, conversionValueInLocalCurrency: '0' }] }
      : { id: Number(id), name: 'Shop', currency: 'EUR', status: 'ACTIVE' },
  },
  pinterest: { reply: (path, id) => path.endsWith('/analytics') ? [{ AD_ACCOUNT_ID: id, SPEND_IN_MICRO_DOLLAR: 0, PAID_IMPRESSION: 0, OUTBOUND_CLICK_1: 0, TOTAL_CHECKOUT: 0, TOTAL_CHECKOUT_VALUE_IN_MICRO_DOLLAR: 0 }] : { id, name: 'Shop' } },
  reddit: { reply: path => path.endsWith('/reports') ? { data: { metrics: [{ spend: 0, impressions: 0, clicks: 0, conversion_purchase_clicks: 0, conversion_purchase_views: 0, conversion_purchase_total_value: 0 }] } } : { data: { name: 'Shop', time_zone_id: 'GMT' } } },
  snapchat: {
    reply: (path, id) => path.endsWith('/stats')
      ? { request_status: 'SUCCESS', total_stats: [{ sub_request_status: 'SUCCESS', total_stat: { id, breakdown_stats: { campaign: [{ id: '1', stats: { spend: 0, impressions: 0, swipes: 0, conversion_purchases: 0, conversion_purchases_value: 0 } }] } } }] }
      : { request_status: 'SUCCESS', adaccounts: [{ sub_request_status: 'SUCCESS', adaccount: { id, name: 'Shop', currency: 'EUR', timezone: 'UTC', status: 'ACTIVE' } }] },
  },
  spotify: {
    ids: ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'],
    reply: (_path, id) => ({ granularity: 'LIFETIME', rows: [{ entity_type: 'AD_ACCOUNT', entity_id: id, entity_name: 'Shop', stats: ['SPEND', 'IMPRESSIONS', 'CLICKS', 'PURCHASES', 'REVENUE'].map(field_type => ({ field_type, field_value: 0 })) }] }),
  },
  x: {
    reply: (path, id, url) => {
      if (path.endsWith('/campaigns')) return { data: [{ id: 'c1', name: 'Brand', currency: 'EUR', funding_instrument_id: 'f1', entity_status: 'ACTIVE', deleted: false, budget_optimization: 'CAMPAIGN', daily_budget_amount_local_micro: 1, total_budget_amount_local_micro: null }], next_cursor: null };
      if (!path.includes('/stats/')) return { data: { id, name: 'Shop', timezone: 'UTC', approval_status: 'ACCEPTED', deleted: false } };
      const query = Object.fromEntries(url.searchParams);
      return {
        data_type: 'stats', time_series_length: 1, request: { params: { ...query, entity_ids: ['c1'], metric_groups: query.metric_groups!.split(',') } },
        data: [{ id: 'c1', id_data: [{ segment: null, metrics: { billed_charge_local_micro: [0], impressions: [0], url_clicks: [0] } }] }],
      };
    },
  },
  ebay: {
    ids: ['EBAY_US', 'EBAY_DE'],
    reply: path => {
      if (path.endsWith('/ad_campaign')) return { campaigns: ['EBAY_US', 'EBAY_DE'].map((marketplaceId, index) => ({ campaignId: String(index + 1), campaignStatus: 'RUNNING', marketplaceId, fundingStrategy: { fundingModel: 'COST_PER_SALE' } })), total: 2 };
      if (path.endsWith('/ad_report_task')) return new Response(null, { status: 202, headers: { location: 'https://api.ebay.com/sell/marketing/v1/ad_report_task/1' } });
      if (path.endsWith('/ad_report_task/1')) return { reportTaskStatus: 'SUCCESS', reportId: '1' };
      return new Response('campaign_id\timpressions\tclicks\tad_fees\tsales\tsale_amount\n1\t0\t0\t0\t0\t0\n');
    },
  },
};
/** The key of these platforms opens one account. */
const ONE_ACCOUNT = ['openai', 'gravity'];
const NO_ADS = ['matomo', 'posthog'];

let platform: Platform, readable: string, refused: string;
let providers: ReturnType<typeof providerModules>;
beforeAll(() => {
  vi.spyOn(EbayClient.prototype, 'wait').mockResolvedValue();
  // Clients keep the fetch they are created with.
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (/token/i.test(url.pathname)) return Response.json({ access_token: 'x', refresh_token: 'x', expires_in: 3600, token_type: 'bearer', scope: '' });
    // Platforms name the account in the address, in a header or in the body.
    if (`${url} ${JSON.stringify([...new Headers(init.headers)])} ${String(init.body)}`.includes(refused)) return platform.refusal?.() ?? Response.json({ message: 'No permission' }, { status: 403 });
    const reply = platform.reply(url.pathname, readable, url);
    return reply instanceof Response ? reply : Response.json(reply);
  });
  providers = providerModules();
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('covers every ad platform', () => {
  expect([...Object.keys(PLATFORMS), ...ONE_ACCOUNT, ...NO_ADS].sort()).toEqual(providers.map(({ provider }) => provider.id).sort());
});

describe.each(Object.entries(PLATFORMS))('%s report', (id, answers) => {
  const ids = answers.ids ?? IDS;
  const report = (accountIds: string[]) => {
    platform = answers;
    [readable, refused] = ids;
    return providers.find(({ provider }) => provider.id === id)!.provider.report({ accountIds, level: 'account', metrics: METRICS, dateRange: { start: DAY, end: DAY } });
  };

  it('keeps the readable account and names the refused one', async () => {
    const { rows, errors } = await report([ids[1], ids[0]]);
    expect(rows).toMatchObject([{ accountId: ids[0], metrics: { spend: 0, impressions: 0, clicks: 0 } }]);
    expect(errors).toEqual([{ missing: `Account ${ids[1]} could not be read.`, reason: expect.any(String) }]);
  });

  it('fails when the platform refuses the only account', async () => {
    await expect(report([ids[1]])).rejects.toThrow();
  });

  it('leaves out every ratio of an account without delivery', async () => {
    const { rows } = await report([ids[0]]);
    expect(rows).toHaveLength(1);
    expect(RATIOS.filter(metric => metric in rows[0]!.metrics)).toEqual([]);
  });
});
