import { NextRequest } from 'next/server';
import { z } from 'zod';
import { decryptSecret } from '@/lib/crypto';
import { sessionPrincipal, requireScope } from '@/lib/auth/principal';
import { loadToolSelection } from '@/lib/assistants/tool-catalog';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { fixedError, HttpError, isSameOrigin, noStoreJson, readInput } from '@/lib/http';
import {
  binding,
  campaign,
  fields,
  inspect,
  networks,
  query,
  shopCookie,
  type Product,
  type Session,
  type Ad,
} from '@/lib/marketplace/shopify';

const id = z.string().min(1).max(256);
const account = { provider: networks, account: id };
const pending = id.optional();
const schema = z.intersection(
  z.object({ project: id, shop: id }),
  z.discriminatedUnion('action', [
    z.object({ action: z.literal('disconnect') }),
    z.object({ action: z.literal('load'), search: z.string().max(80) }),
    z.object({ action: z.literal('scan'), ...account }),
    z.object({
      action: z.literal('pause'),
      ...account,
      ad: id,
      group: id.optional(),
      campaign: id.optional(),
      pending,
    }),
    z.object({
      action: z.literal('campaign'),
      ...account,
      category: z.literal('none').optional(),
      handle: id,
      budget: z.string().regex(/^\d{1,7}(\.\d{1,2})?$/),
      pending,
    }),
  ]),
);
export async function POST(req: NextRequest) {
  if (!isSameOrigin(req)) return new Response(null, { status: 403 });
  try {
    const input = await readInput(req, schema);
    const p = await sessionPrincipal();
    requireScope(p, 'tools:read');
    if (!p.userId || input.project !== p.organizationId || !['owner', 'admin'].includes(p.role ?? ''))
      throw new HttpError('Check the selected project and your role.', 403);
    const s = decryptSecret<Session>(
      req.cookies.get(shopCookie)?.value ?? '',
      binding(p.userId, p.organizationId),
    );
    if (s.shop !== input.shop || Date.now() >= s.until)
      throw new HttpError('Reconnect the store to continue.', 401);
    if (input.action === 'disconnect') {
      const response = noStoreJson({ ok: true });
      response.cookies.set(shopCookie, '', { maxAge: 0, path: '/', secure: true, httpOnly: true });
      return response;
    }
    const runtime = await createTenantRuntime(p, { surface: 'api', catalog: await loadToolSelection(p) });
    const call = (name: string, args: Record<string, unknown>) =>
      runtime.registry.call(name, args, runtime.ctx);
    if (input.action === 'load') {
      const term = input.search.replace(/[^\p{L}\p{N} -]/gu, ' ').trim();
      const catalog = await query<{ products: { nodes: Product[]; pageInfo: { hasNextPage: boolean } } }>(
        s,
        'query($search:String!){products(first:24,query:$search){nodes{' +
          fields +
          '} pageInfo{hasNextPage}}}',
        { search: 'status:active' + (term ? ' AND title:"' + term + '"' : '') },
      );
      const { accounts, errors } = (await call('accounts_list', { continue_on_error: true })) as {
        accounts: { id: string; name: string; provider: string; currency?: string }[];
        errors: unknown[];
      };
      return noStoreJson({
        ...catalog.products,
        accounts: accounts.filter((a) => networks.safeParse(a.provider).success),
        partial: !!errors.length,
      });
    }
    const { provider, account: account_id } = input;
    if (input.action === 'scan') {
      const { shop } = await query<{ shop: { primaryDomain: { host: string } } }>(
        s,
        '{shop{primaryDomain{host}}}',
      );
      const data = (await call('ads_list', {
        provider,
        account_id,
        include_creatives: true,
        limit: 100,
      })) as { ads: { id: string }[]; creatives?: Ad[]; truncated: boolean };
      const active = (data.creatives ?? []).filter((a) =>
        ['ACTIVE', 'ENABLED', 'ENABLE'].includes(a.status?.toUpperCase() ?? ''),
      );
      const rows = await inspect(s, active, [s.shop, shop.primaryDomain.host.toLowerCase()]);
      return noStoreJson({ rows, omitted: data.ads.length - active.length, truncated: data.truncated });
    }
    requireScope(p, 'tools:write');
    let tool: string, args: Record<string, unknown>;
    if (input.action === 'pause') {
      tool = 'ad_set_status';
      args = {
        provider,
        account_id,
        ad_id: input.ad,
        status: 'paused',
        ...(input.group ? { ad_group_id: input.group } : {}),
        ...(input.campaign ? { campaign_id: input.campaign } : {}),
      };
    } else {
      if (provider === 'meta' && input.category !== 'none')
        throw new HttpError('Confirm special ad category eligibility.', 400);
      if (provider === 'meta') {
        const { accounts } = (await call('accounts_list', { provider })) as {
          accounts: { id: string; currency?: string }[];
        };
        const currency = accounts.find((a) => a.id === account_id)?.currency;
        if (
          !currency ||
          new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
            .maximumFractionDigits !== 2
        )
          throw new HttpError('Meta drafts require a known two-decimal account currency.', 400);
      }
      const { productByIdentifier: product } = await query<{ productByIdentifier: Product | null }>(
        s,
        'query($handle:String!){productByIdentifier(identifier:{handle:$handle}){' + fields + '}}',
        { handle: input.handle },
      );
      if (!product) throw new HttpError('Product not found. Refresh the catalog.', 409);
      tool = provider + '_create_campaign';
      args = campaign(provider, account_id, product, input.budget);
    }
    if (input.pending) args.pending_operation_id = input.pending;
    return noStoreJson(await call(tool, args));
  } catch (e) {
    return fixedError(
      'shopify',
      e,
      'Could not complete this request. Check your store connection, account access and project policies. Refresh before retrying.',
      400,
    );
  }
}
