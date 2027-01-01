import { binding, shopCookie } from '@adport/integrations/shopify';
import { randomBytes } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { sessionPrincipal, requireScope } from '@/lib/auth/principal';
import { loadToolSelection } from '@/lib/assistants/tool-catalog';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { encryptSecret, decryptSecret } from '@/lib/crypto';
import { env } from '@/lib/env';
import { isSameOrigin } from '@/lib/http';
import {
  authorize,
  launchCookie,
  checkCallback,
  compare,
  exchangeCode,
  provider,
  store,
} from '@adport/integrations/commerce';

type Context = { params: Promise<{ app: string }> };
type Pending = {
  catalog?: boolean;
  state: string;
  shop: string;
  user: string;
  project: string;
  until: number;
};
const options = { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 600, path: '/' } as const;
async function connection(ctx: Context) {
  const app = provider.parse((await ctx.params).app);
  const e = env();
  const client = app === 'shopify' ? e.SHOPIFY_CLIENT_ID : e.HUBSPOT_CLIENT_ID;
  const secret = app === 'shopify' ? e.SHOPIFY_CLIENT_SECRET : e.HUBSPOT_CLIENT_SECRET;
  if (!client || !secret) throw Error('Unavailable');
  const principal = await sessionPrincipal();
  requireScope(principal, 'tools:read');
  if (!principal.userId || !['owner', 'admin'].includes(principal.role ?? '')) throw Error('Denied');
  const callback = new URL('/api/compare/' + app, e.ADPORT_CLOUD_BASE_URL).href;
  return {
    app,
    client,
    secret,
    callback,
    principal,
    user: principal.userId,
    project: principal.organizationId,
  };
}

export async function POST(request: NextRequest, ctx: Context) {
  if (!isSameOrigin(request)) return new Response(null, { status: 403 });
  try {
    const c = await connection(ctx);
    const form = await request.formData();
    if (form.get('project') !== c.project) throw Error('Project changed');
    const catalog = c.app === 'shopify';
    let shop = '';
    if (catalog) {
      if (form.has('shop')) throw Error('Manual store entry is not supported');
      const launch = decryptSecret<{ shop: string; until: number }>(
        request.cookies.get(launchCookie)?.value ?? '',
        launchCookie,
      );
      if (!(launch.until > Date.now()) || form.get('launch') !== String(launch.until))
        throw Error('Reopen Adport in Shopify');
      shop = store.parse(launch.shop);
    }
    const pending: Pending = {
      catalog,
      shop,
      state: (catalog ? 'catalog-' : '') + randomBytes(32).toString('base64url'),
      user: c.user,
      project: c.project,
      until: Date.now() + 600000,
    };
    const grant = authorize({ ...c, shop }, pending.state);

    const url = grant.href.replaceAll('&', '&amp;');
    const response = new NextResponse(
      '<!doctype html><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=' +
        url +
        '"><a href="' +
        url +
        '">Continue</a>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
    const key = '__Host-compare-' + c.app;
    response.cookies.set(key, encryptSecret(pending, key), options);
    if (catalog) response.cookies.set(launchCookie, '', { ...options, maxAge: 0 });
    response.cookies.delete({ name: key + '-result', secure: true, path: '/' });
    return response;
  } catch {
    return new Response('Check your project, permissions and connection settings.', { status: 400 });
  }
}

export async function GET(request: NextRequest, ctx: Context) {
  const app = provider.safeParse((await ctx.params).app);
  if (!app.success) return new Response(null, { status: 404 });
  const key = '__Host-compare-' + app.data;
  const back = new URL(app.data === 'shopify' ? '/shopify' : '/compare/hubspot', env().ADPORT_CLOUD_BASE_URL);
  if (app.data === 'shopify' && request.nextUrl.searchParams.get('state')?.startsWith('install-')) {
    const installKey = key + '-install';
    let launch = '';
    try {
      const pending = decryptSecret<Pick<Pending, 'shop' | 'state' | 'until'>>(
        request.cookies.get(installKey)?.value ?? '',
        installKey,
      );
      const { SHOPIFY_CLIENT_ID: client, SHOPIFY_CLIENT_SECRET: secret } = env();
      if (!client || !secret || pending.until <= Date.now()) throw Error('Unavailable');
      const c = {
        app: app.data,
        shop: pending.shop,
        client,
        secret,
        callback: new URL('/api/compare/shopify', back).href,
      };
      const code = checkCallback(c, request.nextUrl.searchParams, pending.state);
      // Installation never selects an Adport project or reads orders. Discard the online token.
      await exchangeCode(c, code);
      launch = encryptSecret({ shop: c.shop, until: Date.now() + 600000 }, launchCookie);
    } catch {
      back.searchParams.set('error', '1');
    }
    const response = NextResponse.redirect(back, 303);
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.cookies.set(installKey, '', { ...options, maxAge: 0 });
    response.cookies.set(launchCookie, launch, { ...options, maxAge: launch ? 600 : 0 });
    if (launch) response.cookies.set(shopCookie, '', { ...options, maxAge: 0 });
    return response;
  }
  let result = '';
  try {
    const pending = decryptSecret<Pending>(request.cookies.get(key)?.value ?? '', key);
    const c = { ...(await connection(ctx)), shop: pending.shop };
    if (pending.until <= Date.now() || pending.user !== c.user || pending.project !== c.project)
      throw Error('Expired');
    if (c.app === 'shopify' && pending.catalog) {
      back.pathname = '/shopify';
      const token = await exchangeCode(c, checkCallback(c, request.nextUrl.searchParams, pending.state));
      const response = NextResponse.redirect(back, 303);
      response.headers.set('Referrer-Policy', 'no-referrer');
      response.cookies.set(key, '', { ...options, maxAge: 0 });
      response.cookies.set(
        shopCookie,
        encryptSecret({ shop: c.shop, token, until: Date.now() + 1800000 }, binding(c.user, c.project)),
        { ...options, maxAge: 1800 },
      );
      return response;
    }
    if (c.app === 'shopify') throw Error('Expired connection');
    const code = checkCallback(c, request.nextUrl.searchParams, pending.state);

    const data = await projectSpend(c.principal);
    const report = await compare(c, code, data);
    const encrypted = encryptSecret(
      { report, until: Date.now() + 300000 },
      key + '-result:' + c.user + ':' + c.project,
    );
    if (encrypted.length > 3600) throw Error('Report too large');
    result = encrypted;
  } catch {
    back.searchParams.set('error', '1');
  }
  const response = NextResponse.redirect(back, 303);
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.cookies.set(key, '', { ...options, maxAge: 0 });
  response.cookies.set(key + '-result', result, { ...options, maxAge: result ? 300 : 0 });
  return response;
}

async function projectSpend(principal: Awaited<ReturnType<typeof connection>>['principal']) {
  const runtime = await createTenantRuntime(principal, {
    surface: 'api',
    catalog: await loadToolSelection(principal),
  });
  return runtime.registry.call(
    'report',
    { date_range: 'yesterday', level: 'account', limit: 1000, metrics: ['spend'] },
    runtime.ctx,
  );
}
