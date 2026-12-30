import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { Button, Input } from '@/components/ui/controls';
import { sessionPrincipal } from '@/lib/auth/principal';
import { decryptSecret } from '@/lib/crypto';
import { env } from '@/lib/env';
import { provider, type compare } from '@/lib/marketplace/commerce';

export default async function Compare({
  params,
  searchParams,
}: {
  params: Promise<{ app: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const parsed = provider.safeParse((await params).app);
  if (!parsed.success) notFound();
  const app = parsed.data;
  const shop = app === 'shopify';
  const name = shop ? 'Shopify' : 'HubSpot';
  const e = env();
  const ready = shop
    ? e.SHOPIFY_CLIENT_ID && e.SHOPIFY_CLIENT_SECRET
    : e.HUBSPOT_CLIENT_ID && e.HUBSPOT_CLIENT_SECRET;
  const principal = await sessionPrincipal().catch(() => null);
  const allowed =
    principal?.userId &&
    principal.scopes.includes('tools:read') &&
    ['admin', 'owner'].includes(principal.role ?? '');
  const key = '__Host-compare-' + app + '-result';
  const value = (await cookies()).get(key)?.value;
  let report;
  if (value && principal && allowed) {
    try {
      const result = decryptSecret<{ until: number; report: Awaited<ReturnType<typeof compare>> }>(
        value,
        key + ':' + principal.userId + ':' + principal.organizationId,
      );
      if (result.until > Date.now()) report = result.report;
    } catch {
      /* A result from another user or project cannot be displayed here. */
    }
  }
  return (
    <main style={{ maxWidth: 700, margin: 'auto', padding: '7vh 5vw' }}>
      <h1>{name} and ad spend</h1>
      <p>
        Compare yesterday’s ad spend with{' '}
        {shop
          ? 'paid orders created that day, net of refunds and excluding tests and cancellations'
          : 'deals closed as won that day'}{' '}
        in UTC. These totals do not attribute sales to ads.
      </p>
      {!ready ? (
        <p>Registration is in progress. Check back soon.</p>
      ) : !principal || !allowed ? (
        <p>
          <a href="/dashboard">Sign in and select a project</a> as its owner or administrator, then return
          here.
        </p>
      ) : (
        <>
          {report && (
            <section>
              <h2>{report.day}</h2>
              {report.rows.map((r) => (
                <p key={r.currency}>
                  <strong>{r.currency}</strong> · Spend {r.spend?.toFixed(2) ?? 'N/A'} ·{' '}
                  {shop ? 'Sales' : 'Won deals'} {r.sales.toFixed(2)} · {r.ratio?.toFixed(2) ?? 'N/A'}× spend
                </p>
              ))}
            </section>
          )}
          {(await searchParams).error && (
            <p role="alert">
              Could not compare complete totals. Check your permissions, currencies and project before trying
              again.
            </p>
          )}
          <form action={'/api/compare/' + app} method="post" style={{ display: 'grid', gap: 16 }}>
            <input name="project" type="hidden" value={principal.organizationId} />
            <p>
              Project {principal.organizationId}. Authorize a single read. Adport discards the {name} access
              token after the comparison.
            </p>
            {shop && (
              <label>
                Store domain <Input required name="shop" placeholder="store.myshopify.com" />
              </label>
            )}
            <Button type="submit" className="button">
              Compare with {name}
            </Button>
          </form>
        </>
      )}
    </main>
  );
}
