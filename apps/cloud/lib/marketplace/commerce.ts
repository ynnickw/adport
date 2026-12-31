import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { sales as orders } from '../../../../integrations/reporting/shopify/sales.mjs';
import { sales as deals } from '../../../../integrations/reporting/hubspot/sales.mjs';
import { summary } from './summary';

export const provider = z.enum(['shopify', 'hubspot']);
export const store = z.string().regex(/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]?\.myshopify\.com$/);
export type Connection = {
  app: z.infer<typeof provider>;
  shop: string;
  client: string;
  secret: string;
  callback: string;
};

export function authorize(c: Connection, state: string) {
  const shopify = c.app === 'shopify';
  const url = new URL(
    shopify
      ? 'https://' + store.parse(c.shop) + '/admin/oauth/authorize'
      : 'https://app.hubspot.com/oauth/authorize',
  );
  url.search = new URLSearchParams({
    client_id: c.client,
    redirect_uri: c.callback,
    state,
    scope: shopify ? 'read_orders' : 'oauth crm.objects.deals.read',
  }).toString();
  if (shopify) url.searchParams.append('grant_options[]', 'per-user');
  return url;
}

export function checkCallback(c: Connection, params: URLSearchParams, state: string) {
  if (
    !state ||
    params.get('state') !== state ||
    params.has('error') ||
    !params.get('code') ||
    new Set(params.keys()).size !== params.size
  )
    throw Error('Invalid response');
  if (c.app === 'shopify') {
    verifyShopify(params, c.shop, c.secret);
  }
  return params.get('code')!;
}

function verifyShopify(params: URLSearchParams, shop: string, secret: string) {
  const query = new URLSearchParams(params);
  const signature = query.get('hmac') ?? '';
  query.delete('hmac');
  query.sort();
  const expected = createHmac('sha256', secret).update(query.toString()).digest();
  if (
    query.get('shop') !== store.parse(shop) ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    !timingSafeEqual(expected, Buffer.from(signature, 'hex'))
  )
    throw Error('Invalid Shopify signature');
}

export function installShop(params: URLSearchParams, secret: string) {
  const shop = store.parse(params.get('shop'));
  const timestamp = params.get('timestamp') ?? '';
  if (
    new Set(params.keys()).size !== params.size ||
    !/^\d{10}$/.test(timestamp) ||
    Math.abs(Date.now() - Number(timestamp) * 1000) > 300000
  )
    throw Error('Invalid install request');
  verifyShopify(params, shop, secret);
  return shop;
}

export async function exchangeCode(c: Connection, code: string) {
  const shopify = c.app === 'shopify';
  const url = shopify
    ? 'https://' + store.parse(c.shop) + '/admin/oauth/access_token'
    : 'https://api.hubapi.com/oauth/2026-03/token';
  const body = new URLSearchParams({ client_id: c.client, client_secret: c.secret, code });
  if (!shopify) {
    body.set('grant_type', 'authorization_code');
    body.set('redirect_uri', c.callback);
  }
  const res = await fetch(url, {
    method: 'POST',
    body,
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw Error('Connection failed');
  return z
    .string()
    .min(1)
    .parse((await res.json()).access_token);
}

export async function compare(c: Connection, code: string, raw: unknown) {
  const report = summary(raw);
  if (!report.rows.length || report.start !== report.end) throw Error('No daily data');
  const shopify = c.app === 'shopify';
  const token = await exchangeCode(c, code);
  const values = shopify
    ? await orders(report, { SHOPIFY_ADMIN_TOKEN: token, SHOPIFY_SHOP: c.shop })
    : await deals(report, { HUBSPOT_TOKEN: token });
  return totalsByCurrency(report, values);
}

export function sampleSpend(now = new Date()) {
  const day = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
  return {
    resolved_date_range: { start: day, end: day },
    summary: {
      complete: true,
      groups: [
        { currency: 'USD', metrics: { spend: 120 } },
        { currency: 'EUR', metrics: { spend: 80 } },
      ],
    },
    warnings: [],
    errors: [],
  };
}

export function sampleComparison() {
  return totalsByCurrency(summary(sampleSpend()), [
    { currency: 'USD', amount: 250 },
    { currency: 'USD', amount: 170 },
    { currency: 'EUR', amount: 200 },
  ]);
}

function totalsByCurrency(report: ReturnType<typeof summary>, values: Awaited<ReturnType<typeof orders>>) {
  const totals = new Map<string, number>();
  for (const { currency, amount } of values) {
    if (
      !currency ||
      !/^[A-Z]{3}$/.test(currency) ||
      amount == null ||
      !String(amount).trim() ||
      !Number.isFinite(Number(amount))
    )
      throw Error('Incomplete sales data');
    totals.set(currency, (totals.get(currency) ?? 0) + Number(amount));
  }
  const rows = report.rows.map(({ currency, spend }) => {
    const sales = totals.get(currency) ?? 0;
    totals.delete(currency);
    return { currency, spend, sales, ratio: spend && spend > 0 ? sales / spend : null };
  });
  for (const [currency, sales] of totals) rows.push({ currency, sales, spend: null, ratio: null });
  return { day: report.start, rows };
}
