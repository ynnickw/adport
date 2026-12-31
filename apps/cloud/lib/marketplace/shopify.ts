import { z } from 'zod';
import { store } from './commerce';

export const networks = z.enum(['google', 'meta', 'tiktok']);
export type Network = z.infer<typeof networks>;
export type Session = { shop: string; token: string; until: number };
export type Product = {
  handle: string;
  title: string;
  onlineStoreUrl: string | null;
  status: string;
  featuredImage?: { url: string } | null;
  variants: { nodes: { id: string; availableForSale: boolean }[]; pageInfo: { hasNextPage: boolean } };
};
export type Ad = {
  id: string;
  name: string;
  status?: string;
  campaign_id?: string;
  ad_group_id?: string;
  headlines: string[];
  descriptions: string[];
  landing_urls: string[];
};
export type Discount = { codeDiscount: { status?: string; endsAt?: string | null } };
export const fields =
  'handle title status onlineStoreUrl featuredImage { url } variants(first: 30) { nodes { id availableForSale } pageInfo { hasNextPage } }';

export async function query<T>(
  s: Session,
  query: string,
  variables: Record<string, string> = {},
): Promise<T> {
  const response = await fetch('https://' + store.parse(s.shop) + '/admin/api/2026-10/graphql.json', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': s.token },
    body: JSON.stringify({ query, variables }),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Error('Shopify unavailable');
  const body = await response.json();
  if (body.errors?.length || !body.data) throw Error('Shopify returned incomplete results');
  return body.data;
}

export function availability(p: Product | null, variant?: string | null) {
  if (!p) return 'Product not found. Check for a redirect';
  if (p.status !== 'ACTIVE' || !p.onlineStoreUrl) return 'Product unavailable on the online store';
  if (variant !== null && variant !== undefined && !/^\d+$/.test(variant)) return 'Check variant parameter';
  const matches = p.variants.nodes.filter((v) => !variant || v.id.split('/').pop() === variant);
  if (matches.some((v) => v.availableForSale)) return '';
  if (p.variants.pageInfo.hasNextPage && (!variant || !matches.length)) return 'More variants than checked';
  if (!matches.length) return 'Variant not found';
  return variant ? 'Variant sold out' : 'Product sold out';
}

export function targets(ad: Ad, hosts: string[]) {
  const codes = new Set<string>();
  const products: { handle: string; variant: string | null }[] = [];
  let skipped = 0,
    matched = false;
  for (const url of ad.landing_urls) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      skipped++;
      continue;
    }
    if (
      !['http:', 'https:'].includes(u.protocol) ||
      !hosts.includes(u.hostname) ||
      u.port ||
      u.username ||
      u.password
    ) {
      skipped++;
      continue;
    }
    matched = true;
    const pathCode = u.pathname.match(/^\/discount\/([\w-]+)\/?$/i)?.[1];
    const coupon = pathCode || u.searchParams.get('discount');
    if (coupon && /^[\w-]{2,64}$/.test(coupon)) codes.add(coupon.toUpperCase());
    if (pathCode && u.searchParams.has('redirect')) {
      try {
        u = new URL(u.searchParams.get('redirect')!, u);
      } catch {
        skipped++;
        continue;
      }
      if (!hosts.includes(u.hostname)) {
        skipped++;
        continue;
      }
    }
    const handle = u.pathname.match(
      /^(?:\/[a-z]{2}(?:-[a-z]{2})?)?(?:\/collections\/[\w-]+)?\/products\/([\w-]+)\/?$/i,
    )?.[1];
    if (handle) products.push({ handle, variant: u.searchParams.get('variant') });
    else skipped++;
  }
  if (matched)
    for (const line of [...ad.headlines, ...ad.descriptions]) {
      for (const m of line.matchAll(
        /\b(?:promo\s+|discount\s+|coupon\s+)?code\b\s*[:=–-]?\s*["“']?([a-z0-9][\w-]{2,63})\b/gi,
      )) {
        if (
          !['THE', 'FOR', 'AND', 'WITH', 'AT', 'THIS', 'NOW', 'TODAY', 'BELOW'].includes(m[1]!.toUpperCase())
        )
          codes.add(m[1]!.toUpperCase());
      }
    }
  return { products, codes: [...codes], skipped: skipped + Number(!ad.landing_urls.length) };
}

export function discountProblem(value: Discount | null) {
  if (!value) return 'Code not found';
  const d = value.codeDiscount;
  if (d.status === 'ACTIVE' && (!d.endsAt || Date.parse(d.endsAt) > Date.now())) return '';
  if (d.status === 'SCHEDULED') return 'Not active yet';
  if (d.status === 'EXPIRED' || (d.endsAt && Date.parse(d.endsAt) <= Date.now())) return 'Expired';
  return 'Could not verify code';
}

// Only send exact handles and codes as variables to the connected store. Never fetch ad-supplied URLs.
export async function inspect(s: Session, ads: Ad[], hosts: string[]) {
  const rows = ads.map((ad) => ({ ad, ...targets(ad, hosts) }));
  const handles = [...new Set(rows.flatMap((r) => r.products.map((p) => p.handle)))];
  const codes = [...new Set(rows.flatMap((r) => r.codes))];
  const products = new Map<string, Product | null>(),
    discounts = new Map<string, Discount | null>();
  const keys = [
    ...handles.slice(0, 40).map((value) => ({ value, product: true })),
    ...codes.slice(0, 40).map((value) => ({ value, product: false })),
  ];
  for (let start = 0; start < keys.length; start += 8) {
    const batch = keys.slice(start, start + 8);
    const vars = Object.fromEntries(batch.map(({ value }, i) => ['v' + i, value]));
    const selection = batch
      .map(
        ({ product }, i) =>
          'r' +
          i +
          ': ' +
          (product
            ? 'productByIdentifier(identifier:{handle:$v' + i + '}) { ' + fields + ' }'
            : 'codeDiscountNodeByCode(code:$v' +
              i +
              ') { codeDiscount { __typename ... on DiscountCodeBasic {status endsAt} ... on DiscountCodeFreeShipping {status endsAt} ... on DiscountCodeBxgy {status endsAt} ... on DiscountCodeApp {status endsAt} } }'),
      )
      .join(' ');
    const data = await query<Record<string, Product | Discount | null>>(
      s,
      'query(' + batch.map((_, i) => '$v' + i + ':String!').join(',') + '){' + selection + '}',
      vars,
    );
    batch.forEach(({ product, value }, i) => {
      const result = data['r' + i];
      if (result === undefined) throw Error('Missing result');
      if (product) products.set(value, result as Product | null);
      else discounts.set(value, result as Discount | null);
    });
  }
  return rows.map(({ ad, products: links, codes, skipped }) => {
    const issues: string[] = [];
    let confirmed = false;
    for (const { handle, variant } of links) {
      const p = products.get(handle);
      const reason = p === undefined ? 'Scan limit reached' : availability(p, variant);
      if (
        ['Product sold out', 'Variant sold out', 'Product unavailable on the online store'].includes(reason)
      )
        confirmed = true;
      if (reason) issues.push(handle + (variant ? ' / ' + variant : '') + ' · ' + reason);
    }
    for (const code of codes) {
      const d = discounts.get(code);
      const reason = d === undefined ? 'Scan limit reached' : discountProblem(d);
      if (reason === 'Expired' || reason === 'Not active yet') confirmed = true;
      if (reason) issues.push(code + ' · ' + reason);
    }
    return {
      confirmed,
      id: ad.id,
      name: ad.name || ad.id,
      campaign: ad.campaign_id,
      group: ad.ad_group_id,
      issues: [...new Set(issues)],
      skipped,
      checked: links.length + codes.length,
    };
  });
}

export function campaign(provider: Network, account_id: string, product: Product, budget: string) {
  if (availability(product) || !/^\d{1,7}(\.\d{1,2})?$/.test(budget) || Number(budget) <= 0)
    throw Error('Invalid campaign');
  const name = 'Shopify · ' + product.title.slice(0, 62) + ' · ' + product.handle.slice(0, 40);
  const cents = Math.round(Number(budget) * 100);
  if (provider === 'meta')
    return {
      account_id,
      name,
      objective: 'OUTCOME_TRAFFIC',
      status: 'PAUSED',
      daily_budget_cents: cents,
      special_ad_categories: [],
    };
  if (provider === 'tiktok')
    return {
      account_id,
      campaign_name: name,
      objective_type: 'TRAFFIC',
      operation_status: 'DISABLE',
      budget_mode: 'BUDGET_MODE_DAY',
      budget: Number(budget),
    };
  return {
    account_id,
    name,
    status: 'PAUSED',
    daily_budget_micros: cents * 10000,
    channel_type: 'SEARCH',
    bidding_strategy: 'MAXIMIZE_CLICKS',
  };
}

export const shopCookie = '__Host-adport-catalog';

export const binding = (user: string, project: string) => [shopCookie, user, project].join(':');
