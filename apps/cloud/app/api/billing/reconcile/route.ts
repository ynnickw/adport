import { alertBillingFailure } from '@/lib/billing/alerts';
import { safeEqual } from '@/lib/crypto';
import { reconcileBillingSubscriptions } from '@/lib/billing/billing';
import { env } from '@/lib/env';
import { isSelfManaged } from '@/lib/deployment';

export const maxDuration = 60;

export async function GET(request: Request) {
  if (isSelfManaged()) return Response.json({ error: 'Hosted billing is not available.' }, { status: 404 });
  const secret = env().CRON_SECRET;
  if (!secret) return Response.json({ error: 'Billing reconciliation is not configured.' }, { status: 503 });
  if (!safeEqual(request.headers.get('authorization') ?? '', `Bearer ${secret}`)) return Response.json({ error: 'Unauthorized.' }, { status: 401 });
  try {
    const result = await reconcileBillingSubscriptions();
    if (result.failed) await alertBillingFailure('reconciliation');
    return Response.json(result, { status: result.failed ? 500 : 200 });
  } catch {
    await alertBillingFailure('reconciliation');
    return Response.json({ error: 'Billing reconciliation failed.' }, { status: 500 });
  }
}
