import { afterEach, expect, it, vi } from 'vitest';
import {
  availability,
  campaign,
  discountProblem,
  inspect,
  targets,
  type Ad,
  type Product,
} from '@/lib/marketplace/shopify';

const product: Product = {
  handle: 'bag',
  title: 'Bag',
  onlineStoreUrl: 'https://store.example/products/bag',
  status: 'ACTIVE',
  variants: {
    nodes: [
      { id: 'gid://shopify/ProductVariant/11', availableForSale: true },
      { id: 'gid://shopify/ProductVariant/12', availableForSale: false },
    ],
    pageInfo: { hasNextPage: false },
  },
};
const ad: Ad = {
  id: 'ad',
  name: 'Sale',
  headlines: ['Use code: SAVE20'],
  descriptions: [],
  landing_urls: ['https://store.example/products/bag?variant=12'],
};
afterEach(() => vi.unstubAllGlobals());
it('checks the selected variant and distinguishes unavailable and unknown inventory', () => {
  expect(availability(product)).toBe('');
  expect(availability(product, '12')).toBe('Variant sold out');
  expect(availability(product, '13')).toBe('Variant not found');
  expect(availability(null)).toContain('redirect');
  expect(availability({ ...product, onlineStoreUrl: null })).toContain('unavailable');
  expect(
    availability({ ...product, variants: { nodes: [], pageInfo: { hasNextPage: true } } }, '99'),
  ).toContain('More variants');
});
it('never follows external ad destinations or sends unrelated codes to Shopify', () => {
  for (const url of [
    'https://store.example.evil.org/products/bag',
    'https://store.example@evil.org/products/bag',
    'data:text/html,foo',
    'not a URL',
  ]) {
    expect(targets({ ...ad, landing_urls: [url] }, ['store.example'])).toEqual({
      codes: [],
      products: [],
      skipped: 1,
    });
  }
  expect(
    targets({ ...ad, landing_urls: ['https://store.example/discount/SPRING?redirect=%2Fproducts%2Fbag'] }, [
      'store.example',
    ]),
  ).toMatchObject({ codes: ['SPRING', 'SAVE20'], products: [{ handle: 'bag' }] });
});
it('uses Shopify Admin variables, deduplicates checks, and reports expired codes and unavailable variants together', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(Response.json({ data: { r0: product, r1: { codeDiscount: { status: 'EXPIRED' } } } }));
  vi.stubGlobal('fetch', fetcher);
  const rows = await inspect(
    { shop: 'sample.myshopify.com', token: 'demo', until: Date.now() + 9999 },
    [ad, ad],
    ['store.example'],
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]?.[0]).toBe('https://sample.myshopify.com/admin/api/2026-10/graphql.json');
  expect(JSON.parse(fetcher.mock.calls[0]?.[1].body).variables).toEqual({ v0: 'bag', v1: 'SAVE20' });
  expect(rows[0]?.issues).toEqual(['bag / 12 · Variant sold out', 'SAVE20 · Expired']);
  expect(discountProblem({ codeDiscount: { status: 'ACTIVE' } })).toBe('');
  expect(discountProblem(null)).toBe('Code not found');
  expect(discountProblem({ codeDiscount: { status: 'SCHEDULED' } })).toBe('Not active yet');
});
it('creates paused payloads in provider units and refuses unavailable products', () => {
  expect(campaign('google', 'a', product, '19.99')).toMatchObject({
    daily_budget_micros: 19990000,
    status: 'PAUSED',
  });
  expect(campaign('meta', 'a', product, '19.99')).toMatchObject({
    daily_budget_cents: 1999,
    status: 'PAUSED',
  });
  expect(campaign('tiktok', 'a', product, '19.99')).toMatchObject({
    budget: 19.99,
    operation_status: 'DISABLE',
  });
  expect(() => campaign('google', 'a', { ...product, status: 'DRAFT' }, '5')).toThrow();
});
it('separates unconfirmed links from pause suggestions', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ data: { r0: null, r1: null } })));
  const rows = await inspect(
    { shop: 'sample.myshopify.com', token: 'demo', until: Date.now() + 9999 },
    [ad],
    ['store.example'],
  );
  expect(rows[0]?.confirmed).toBe(false);
  expect(rows[0]?.issues).toHaveLength(2);
});
