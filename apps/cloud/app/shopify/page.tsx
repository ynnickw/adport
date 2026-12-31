import { cookies } from 'next/headers';
import Image from 'next/image';
import { Button, Input } from '@/components/ui/controls';
import { sessionPrincipal } from '@/lib/auth/principal';
import { decryptSecret } from '@/lib/crypto';
import { binding, shopCookie, type Session } from '@/lib/marketplace/shopify';
import { Workspace } from './workspace';
import styles from './shop.module.css';

export const metadata = { title: 'Shopify ad checks' };
export default async function Shopify({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const p = await sessionPrincipal().catch(() => null);
  const allowed = p?.userId && p.scopes.includes('tools:read') && ['owner', 'admin'].includes(p.role ?? '');
  const cookie = (await cookies()).get(shopCookie)?.value;
  let shop = '';
  if (cookie && allowed && p?.userId) {
    try {
      const s = decryptSecret<Session>(cookie, binding(p.userId, p.organizationId));
      if (s.until > Date.now()) shop = s.shop;
    } catch {
      /* Different project or session. */
    }
  }
  return (
    <main className={styles.page}>
      <header>
        <Image src="/integrations/shopify.svg" width={36} height={36} alt="" />
        <h1>Shopify ad checks</h1>
        <a href="/dashboard/integrations">Integrations →</a>
      </header>
      {(await searchParams).error && (
        <p role="alert">Shopify could not authorize this session. Please reconnect.</p>
      )}
      {allowed && shop && p ? (
        <Workspace key={shop + p.organizationId} shop={shop} project={p.organizationId} />
      ) : (
        <>
          <section>
            <h2>Check ads against your store</h2>
            <p>
              Find ads for sold-out products, missing variants and expired codes. Start a paused campaign from
              a product you can sell.
            </p>
            {!p ? (
              <a className="button" href="/login?return_to=/shopify">
                Sign in to Adport
              </a>
            ) : !allowed ? (
              <p>Choose a project you administer.</p>
            ) : (
              <form action="/api/compare/shopify" method="post">
                <input type="hidden" name="project" value={p.organizationId} />
                <label>
                  Store domain
                  <Input name="shop" required placeholder="store.myshopify.com" />
                </label>
                <Button type="submit" className="button">
                  Connect Shopify
                </Button>
              </form>
            )}
            <p>Read-only access to products and discounts for 30 minutes. No orders or customer profiles.</p>
          </section>
          <Workspace shop="" project="" demo />
        </>
      )}
    </main>
  );
}
