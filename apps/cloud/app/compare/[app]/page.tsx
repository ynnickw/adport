import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { Button, Checkbox, Input } from '@/components/ui/controls';
import { sessionPrincipal } from '@/lib/auth/principal';
import { decryptSecret } from '@/lib/crypto';
import { env } from '@/lib/env';
import { provider, sampleComparison, type compare } from '@/lib/marketplace/commerce';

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
  let sample = false;
  if (value && principal && allowed) {
    try {
      const result = decryptSecret<{
        sample?: boolean;
        until: number;
        report: Awaited<ReturnType<typeof compare>>;
      }>(value, key + ':' + principal.userId + ':' + principal.organizationId);
      if (result.until > Date.now()) {
        report = result.report;
        sample = shop && result.sample === true;
      }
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
          <a href={principal ? '/dashboard' : '/login?return_to=/compare/' + app}>
            Sign in and select a project
          </a>{' '}
          as its owner or administrator, then return here.
        </p>
      ) : (
        <>
          {report && (
            <Totals
              report={report}
              title={sample ? 'Sample ad spend with Shopify sales' : name + ' comparison'}
              shop={shop}
            />
          )}
          {shop && (
            <details style={{ marginBlock: 24 }}>
              <summary style={{ cursor: 'pointer' }}>View sample comparison</summary>
              <Totals report={sampleComparison()} title="Sample sales and ad spend" shop />
              <p>All figures in this example are fictional. No accounts are queried.</p>
            </details>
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
            {shop && (
              <label>
                <Checkbox name="sample" /> Use sample ad spend (120 USD and 80 EUR) with this store’s actual
                sales. No ad account required.
              </label>
            )}
            {shop && (
              <label>
                <Checkbox required name="shopify_privacy" value="accepted" autoComplete="off" /> On behalf of
                this store, I agree to the{' '}
                <a href="https://www.adport.dev/privacy#shopify" target="_blank" rel="noopener noreferrer">
                  Shopify order comparison privacy terms
                </a>{' '}
                for this comparison.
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

function Totals({
  report,
  title,
  shop,
}: {
  report: Awaited<ReturnType<typeof compare>>;
  title: string;
  shop: boolean;
}) {
  return (
    <section style={{ marginBlock: 20 }}>
      <h2>{title}</h2>
      <p>{report.day} UTC</p>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Currency</th>
              <th>Spend</th>
              <th>{shop ? 'Sales' : 'Won deals'}</th>
              <th>Multiple</th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map((r) => (
              <tr key={r.currency}>
                <th scope="row" style={{ textAlign: 'left', paddingBlock: 8 }}>
                  {r.currency}
                </th>
                <td>{r.spend?.toFixed(2) ?? 'N/A'}</td>
                <td>{r.sales.toFixed(2)}</td>
                <td>{r.ratio == null ? 'N/A' : r.ratio.toFixed(2) + '×'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
