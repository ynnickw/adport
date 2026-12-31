import { createHmac } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { authorize, checkCallback, compare } from '@/lib/marketplace/commerce';
import { summary } from '@/lib/marketplace/summary';
import config from '../next.config';

const shop = {
  app: 'shopify',
  shop: 'sample.myshopify.com',
  client: 'client',
  secret: 'test',
  callback: 'https://app.adport.dev/api/compare/shopify',
} as const;
const hub = { ...shop, app: 'hubspot', shop: '' } as const;
const data = {
  resolved_date_range: { start: '2026-12-27', end: '2026-12-27' },
  errors: [],
  warnings: [],
  summary: {
    complete: true,
    groups: [{ currency: 'USD', account_id: 'private', metrics: { spend: 25, roas: null } }],
  },
};
afterEach(() => {
  vi.unstubAllGlobals();
});

it('only permits Teams framing on the personal tab', async () => {
  const entries = await config.headers!();
  const policies = entries.flatMap(({ source, headers }) =>
    headers
      .filter((h) => h.key === 'Content-Security-Policy')
      .map(({ value }) => ({
        source,
        ancestors: value
          .split(';')
          .map((part) => part.trim())
          .filter((part) => part.startsWith('frame-ancestors ')),
      })),
  );
  expect(policies.map(({ source }) => source)).toEqual(expect.arrayContaining(['/(.*)', '/teams']));
  for (const { source, ancestors } of policies) {
    expect(ancestors, source).toEqual(
      source === '/teams'
        ? [
            'frame-ancestors https://teams.microsoft.com https://*.teams.microsoft.com https://teams.cloud.microsoft',
          ]
        : ["frame-ancestors 'none'"],
    );
  }
});
it('filters account details and rejects incomplete reports', () => {
  expect(JSON.stringify(summary(data))).not.toContain('private');
  for (const change of [
    { warnings: ['warning'] },
    { errors: ['error'] },
    { truncated: true },
    { summary: { complete: false, groups: [] } },
  ])
    expect(() => summary({ ...data, ...change })).toThrow();
});
it('binds callbacks to the store and browser state', () => {
  expect(authorize(shop, 'test').searchParams.get('scope')).toBe('read_orders');
  expect(authorize(hub, 'test').searchParams.get('scope')).toBe('oauth crm.objects.deals.read');
  expect(() => authorize({ ...shop, shop: 'sample.myshopify.com.attacker.test' }, 'test')).toThrow();
  const params = new URLSearchParams('code=a&shop=sample.myshopify.com&state=ok&timestamp=1');
  params.set('hmac', createHmac('sha256', shop.secret).update(params.toString()).digest('hex'));
  expect(checkCallback(shop, params, 'ok')).toBe('a');
  expect(() => checkCallback(shop, params, 'bad')).toThrow();
  expect(() => checkCallback({ ...shop, shop: 'other.myshopify.com' }, params, 'ok')).toThrow();
  params.set('code', 'b');
  expect(() => checkCallback(shop, params, 'ok')).toThrow();
  params.append('code', 'c');
  expect(() => checkCallback(hub, params, 'ok')).toThrow();
});
it('keeps won deals in separate currencies and refuses ambiguous currency', async () => {
  const fetcher = vi
    .fn()
    .mockImplementationOnce(() => Response.json({ access_token: 'test' }))
    .mockImplementationOnce(() =>
      Response.json({
        total: 2,
        results: ['USD', 'EUR'].map((currency) => ({
          properties: { amount: '50', deal_currency_code: currency },
        })),
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  const { rows } = await compare(hub, 'code', data);
  expect(rows).toEqual([
    { currency: 'USD', sales: 50, spend: 25, ratio: 2 },
    { currency: 'EUR', sales: 50, spend: null, ratio: null },
  ]);
  expect(fetcher.mock.calls[1]![1].headers.Authorization).toBe('Bearer test');
  fetcher
    .mockImplementationOnce(() => Response.json({ access_token: 'test' }))
    .mockImplementationOnce(() => Response.json({ total: 1, results: [{ properties: { amount: 3 } }] }));
  await expect(compare(hub, 'code', data)).rejects.toThrow('Incomplete sales');
});
it('uses shop money and drops cancelled orders', async () => {
  const order = {
    displayFinancialStatus: 'PAID',
    currentTotalPriceSet: { shopMoney: { amount: '75', currencyCode: 'USD' } },
  };
  const fetcher = vi
    .fn()
    .mockImplementationOnce(() => Response.json({ access_token: 'test' }))
    .mockImplementationOnce(() =>
      Response.json({
        data: {
          orders: {
            nodes: [order, { ...order, cancelledAt: 'yesterday' }],
            pageInfo: { hasNextPage: false },
          },
        },
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  expect((await compare(shop, 'code', data)).rows[0]?.ratio).toBe(3);
  expect(fetcher.mock.calls[0]![0]).toBe('https://sample.myshopify.com/admin/oauth/access_token');
});

it('accepts only authenticated Shopify compliance deliveries', async () => {
  const { POST } = await import('@/app/api/compare/shopify/privacy/route');
  const { resetEnvForTests } = await import('@/lib/env');
  vi.stubEnv('SHOPIFY_CLIENT_SECRET', 'test-secret');
  resetEnvForTests();
  try {
    const headers = {
      'x-shopify-topic': 'customers/redact',
      'x-shopify-hmac-sha256': createHmac('sha256', 'test-secret').update('{}').digest('base64'),
    };
    const send = (body: string) =>
      POST(
        new Request('https://app.adport.dev/api/compare/shopify/privacy', { method: 'POST', headers, body }),
      );
    expect((await send('{}')).status).toBe(200);
    expect((await send('{"other":1}')).status).toBe(401);
  } finally {
    vi.unstubAllEnvs();
    resetEnvForTests();
  }
});

it('keeps the Shopify example offline and groups yesterday’s sample spend and sales by currency', async () => {
  const { sampleComparison, sampleSpend } = await import('@/lib/marketplace/commerce');
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  expect(sampleSpend(new Date('2027-01-01T00:01Z')).resolved_date_range).toEqual({
    start: '2026-12-31',
    end: '2026-12-31',
  });
  expect(sampleComparison().rows).toEqual([
    { currency: 'USD', spend: 120, sales: 420, ratio: 3.5 },
    { currency: 'EUR', spend: 80, sales: 200, ratio: 2.5 },
  ]);
  expect(fetcher).not.toHaveBeenCalled();
});
