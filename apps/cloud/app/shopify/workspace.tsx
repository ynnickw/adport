'use client';
import { useEffect, useState } from 'react';
import { Button, Input, Checkbox } from '@/components/ui/controls';
import type { Product, Network, inspect } from '@/lib/marketplace/shopify';
import styles from './shop.module.css';

type Account = { provider: Network; id: string; name: string; currency?: string };
type Catalog = {
  nodes: Product[];
  pageInfo: { hasNextPage: boolean };
  accounts: Account[];
  partial: boolean;
};
type Scan = { rows: Awaited<ReturnType<typeof inspect>>; truncated: boolean; omitted: number };
type Args = Record<string, string | undefined>;
type Preview = {
  preview: {
    summary: string;
    changes: string[];
    coercions: string[];
    notes?: string[];
    serverValidated: boolean;
  };
  pending_operation_id?: string;
  dashboard_approval_url?: string;
  applied: boolean;
};
const demoProducts = ['Canvas tote', 'Everyday cap', 'Trail pack'].map((title, i) => ({
  title,
  handle: 'item-' + i,
  status: 'ACTIVE',
  onlineStoreUrl: 'https://example.com/products/item-' + i,
  variants: { nodes: [{ id: '1', availableForSale: i !== 2 }], pageInfo: { hasNextPage: false } },
}));
const examples: Scan = {
  truncated: false,
  omitted: 0,
  rows: ['Trail pack launch', 'Weekend sale', 'Winter collection'].map((name, i) => ({
    confirmed: i < 2,
    id: String(i),
    name,
    issues: [
      [
        'trail-pack · Product sold out',
        'WINTER20 · Expired',
        'winter-set · Product not found. Check for a redirect',
      ][i]!,
    ],
    checked: 1,
    skipped: 0,
    campaign: undefined,
    group: undefined,
  })),
};
const brands = { google: 'Google', meta: 'Meta', tiktok: 'TikTok' };
export function Workspace({
  shop,
  project,
  demo = false,
}: {
  shop: string;
  project: string;
  demo?: boolean;
}) {
  const [catalog, setCatalog] = useState<Catalog>(),
    [index, setIndex] = useState(0),
    [scan, setScan] = useState<Scan | undefined>(demo ? examples : undefined);
  const [monitor, setMonitor] = useState(false);
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState('');
  const [product, select] = useState<Product>(),
    [budget, setBudget] = useState('25'),
    [review, setReview] = useState<{ data: Preview; args: Args }>();
  const account = catalog?.accounts[index];
  async function request<T>(args: Args): Promise<T> {
    const response = await fetch('/api/shopify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...args, shop, project }),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Request failed');
    return data;
  }
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }
  function load(search: string) {
    setReview(undefined);
    select(undefined);
    setScan(undefined);
    setIndex(0);
    setMonitor(false);
    return run(async () => setCatalog(await request<Catalog>({ action: 'load', search })));
  }
  useEffect(() => {
    if (!demo) void load('');
  }, [demo, shop, project]);
  function preview(input: Args) {
    if (!account) return;
    const args = { ...input, account: account.id, provider: account.provider };
    void run(async () => {
      const data = await request<Preview>(args);
      setReview({ data, args });
    });
  }
  async function scanNow() {
    if (!account) return;
    await run(async () => {
      const next = await request<Scan>({ action: 'scan', account: account.id, provider: account.provider });
      setScan(next);
      setMessage('Last checked at ' + new Date().toLocaleTimeString());
    });
  }
  useEffect(() => {
    if (!monitor || !account || busy || review || error) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void scanNow();
    }, 300000);
    return () => clearInterval(timer);
  }, [monitor, account, busy, review, error]);
  const products = demo ? demoProducts : (catalog?.nodes ?? []);
  const issues = scan?.rows.filter((row) => row.issues.length) || [];
  return (
    <div aria-busy={busy}>
      <section>
        <header>
          <h2>{demo ? 'Sample store' : shop}</h2>
          {!demo && (
            <Button
              disabled={busy}
              className="button secondary small"
              onClick={() =>
                run(async () => {
                  await request({ action: 'disconnect' });
                  location.assign('/shopify');
                })
              }
            >
              Disconnect
            </Button>
          )}
        </header>
        {demo ? (
          <p>Fictional ads and products. No changes will be made.</p>
        ) : (
          <>
            {catalog?.partial && <p role="alert">Some ad accounts could not be loaded.</p>}
            {account ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setReview(undefined);
                  setScan(undefined);
                  void scanNow();
                }}
              >
                <label>
                  Ad account
                  <select
                    disabled={busy}
                    value={index}
                    onChange={(e) => {
                      setMonitor(false);
                      setIndex(Number(e.target.value));
                      setScan(undefined);
                      setReview(undefined);
                      select(undefined);
                      setMessage('');
                    }}
                  >
                    {catalog?.accounts.map((a, i) => (
                      <option key={i} value={i}>
                        {brands[a.provider]} · {a.name} ({a.id})
                      </option>
                    ))}
                  </select>
                </label>
                <Button className="button" type="submit" disabled={busy || !!review}>
                  Check ads
                </Button>
              </form>
            ) : (
              catalog && <a href="/dashboard/accounts">Connect a Google, Meta or TikTok ad account →</a>
            )}
            {account && (
              <label>
                <Checkbox checked={monitor} onChange={(e) => setMonitor(e.target.checked)} /> Recheck every
                five minutes while this tab is visible and connected.
              </label>
            )}
            <p>
              Checks up to 100 ads per scan, including direct product links, variant availability and explicit
              discount codes. Review redirects and regional restrictions separately.
            </p>
          </>
        )}
        {busy && <p role="status">Working…</p>}
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        {scan && (
          <>
            <h3>{issues.length} ads to review</h3>
            <p>
              {scan.rows.length} enabled ads · {scan.rows.reduce((n, r) => n + r.skipped, 0)} unverified or
              missing links · {scan.omitted} inactive or unreadable ads
              {scan.truncated ? ' · Partial scan, more ads available' : ''}
            </p>
            {issues.map((r) => (
              <div key={[r.id, r.group].join(':')} className={styles.row}>
                <div>
                  <strong>{r.name}</strong>
                  {r.issues.map((x) => (
                    <p key={x} className={styles.issue}>
                      {x}
                    </p>
                  ))}
                </div>
                {!demo && r.confirmed && (
                  <Button
                    disabled={busy || !!review}
                    className="button secondary small"
                    onClick={() =>
                      preview({ action: 'pause', ad: r.id, group: r.group, campaign: r.campaign })
                    }
                  >
                    Preview pause
                  </Button>
                )}
              </div>
            ))}
          </>
        )}
      </section>
      {review && (
        <section
          role="region"
          aria-label="Review changes"
          ref={(el) => {
            if (el) el.scrollIntoView({ block: 'nearest' });
          }}
        >
          <h2>{review.data.preview.summary}</h2>
          <p>
            {account?.name} · {account?.currency} ·{' '}
            {review.data.preview.serverValidated ? 'Provider validated' : 'Local preview'}
          </p>
          {[
            ...review.data.preview.changes,
            ...review.data.preview.coercions,
            ...(review.data.preview.notes ?? []),
          ].map((x, i) => (
            <p key={i}>{x}</p>
          ))}
          <header>
            <Button disabled={busy} className="button secondary" onClick={() => setReview(undefined)}>
              Close preview
            </Button>
            {review.data.dashboard_approval_url ? (
              <a className="button" href={review.data.dashboard_approval_url}>
                Review in Approvals
              </a>
            ) : (
              review.data.pending_operation_id && (
                <Button
                  disabled={busy}
                  className="button"
                  onClick={() =>
                    run(async () => {
                      const result = await request<Preview>({
                        ...review.args,
                        pending: review.data.pending_operation_id,
                      });
                      if (!result.applied) throw Error('No confirmed change. Check Approvals.');
                      setMessage(
                        review.args.action === 'pause'
                          ? 'Ad paused. Scan again to refresh.'
                          : 'Paused campaign created. Add targeting and your ad before launch.',
                      );
                      setReview(undefined);
                      setScan(undefined);
                    })
                  }
                >
                  {review.args.action === 'pause' ? 'Confirm pause' : 'Create paused campaign'}
                </Button>
              )
            )}
          </header>
        </section>
      )}
      <section>
        <h2>Start with a product</h2>
        {!demo && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void load(String(new FormData(e.currentTarget).get('search') || ''));
            }}
          >
            <Input placeholder="Product title" aria-label="Product title" name="search" maxLength={80} />
            <Button type="submit" className="button secondary" disabled={busy || !!review}>
              Search
            </Button>
          </form>
        )}
        {catalog?.pageInfo.hasNextPage && (
          <p>Showing the first 24 products. Search to narrow the selection.</p>
        )}
        {catalog && !products.length && <p>No active products found.</p>}
        {products.map((p) => {
          const ready = p.onlineStoreUrl && p.variants.nodes.some((v) => v.availableForSale);
          return (
            <div key={p.handle} className={styles.row}>
              <div>
                <strong>{p.title}</strong>
                <p>
                  {!p.onlineStoreUrl
                    ? 'Unpublished'
                    : ready
                      ? 'Available'
                      : p.variants.pageInfo.hasNextPage
                        ? 'Availability unknown'
                        : 'Sold out'}
                </p>
              </div>
              {ready && (
                <Button
                  disabled={busy || !!review}
                  className="button secondary small"
                  onClick={() => {
                    select(p);
                    requestAnimationFrame(() =>
                      document.getElementById('product-draft')?.scrollIntoView({ block: 'nearest' }),
                    );
                  }}
                >
                  Draft campaign
                </Button>
              )}
            </div>
          );
        })}
        {product && (
          <div className={styles.draft} id="product-draft">
            <h3>{product.title}</h3>
            <p>Suggested copy and destination for your ad</p>
            <textarea
              aria-label="Ad copy and landing page"
              key={product.handle}
              defaultValue={[
                'Headline: ' + product.title,
                'Copy: Discover ' + product.title + ' and explore the available options online.',
                'Landing page: ' + product.onlineStoreUrl,
                ...(product.featuredImage ? ['Image: ' + product.featuredImage.url] : []),
                ...(account?.provider === 'google' ? ['Keyword: "' + product.title + '"'] : []),
              ].join('\n')}
              rows={6}
            />
            <p>
              Creates a paused{' '}
              {account?.provider === 'google' ? 'Search campaign with Maximize Clicks' : 'traffic campaign'}{' '}
              and daily budget only. Copy the draft above for the ad. Targeting, ad groups and creative are
              separate steps.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                preview({
                  action: 'campaign',
                  budget,
                  handle: product.handle,
                  category: account?.provider === 'meta' ? 'none' : undefined,
                });
              }}
            >
              <label>
                Daily budget ({account?.currency || 'account currency'})
                <Input
                  type="number"
                  required
                  min="0.01"
                  max="9999999"
                  step="0.01"
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                />
              </label>
              {account?.provider === 'meta' && (
                <label>
                  <Checkbox required /> No special ad category applies
                </label>
              )}
              <Button className="button" type="submit" disabled={!account || busy || !!review}>
                Preview campaign
              </Button>
            </form>
          </div>
        )}
      </section>
    </div>
  );
}
