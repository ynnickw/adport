import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { Button } from '@/components/ui/controls';
import { sessionPrincipal } from '@/lib/auth/principal';
import { decryptSecret } from '@/lib/crypto';
import { env } from '@/lib/env';
import { provider, type compare } from '@adport/integrations/commerce';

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
  if (app === 'shopify') redirect('/shopify');
  const name = 'HubSpot';
  const e = env();
  const ready = e.HUBSPOT_CLIENT_ID && e.HUBSPOT_CLIENT_SECRET;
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
      const result = decryptSecret<{
        until: number;
        report: Awaited<ReturnType<typeof compare>>;
      }>(value, key + ':' + principal.userId + ':' + principal.organizationId);
      if (result.until > Date.now()) {
        report = result.report;
      }
    } catch {
      /* A result from another user or project cannot be displayed here. */
    }
  }
  return (
    <main style={{ maxWidth: 700, margin: 'auto', padding: '7vh 5vw' }}>
      <h1>{name} and ad spend</h1>
      <p>
        Compare yesterday’s ad spend with deals closed as won that day in UTC. These totals do not attribute
        sales to ads.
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
          {report && <Totals report={report} title="HubSpot comparison" />}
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
            <Button type="submit" className="button">
              Compare with {name}
            </Button>
          </form>
        </>
      )}
    </main>
  );
}

function Totals({ report, title }: { report: Awaited<ReturnType<typeof compare>>; title: string }) {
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
              <th>Won deals</th>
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
