import { safeEqual } from '@/lib/crypto';
import { env } from '@/lib/env';
import { logFailure } from '@/lib/http';
import { runMonitoring } from '@/lib/monitoring/run';
import { retrySupportMessages } from '@/lib/support/support';

export const maxDuration = 300;

/** Hourly: check due alerts, build due reports and deliver their emails and late support messages. */
export async function GET(request: Request) {
  const secret = env().CRON_SECRET;
  if (!secret) return Response.json({ error: 'Alerts and scheduled reports are not configured.' }, { status: 503 });
  if (!safeEqual(request.headers.get('authorization') ?? '', `Bearer ${secret}`)) return Response.json({ error: 'Unauthorized.' }, { status: 401 });
  const start = Date.now();
  const result = await runMonitoring();
  await retrySupportMessages().catch(error => logFailure('support_retry', error));
  console.info(JSON.stringify({ event: 'monitoring_run', ms: Date.now() - start, errors: result.errors,
    failed: result.emails.failed, retrying: result.emails.retrying, deferred: result.alerts.deferred + result.budgets.deferred }));
  return Response.json(result, { status: result.errors ? 500 : 200 });
}
