import { timingSafeEqual } from 'node:crypto';
import { env } from '@/lib/env';
import { runMonitoring } from '@/lib/monitoring/run';

export const maxDuration = 300;

/** Hourly: check due alerts, build due reports and deliver their emails. */
export async function GET(request: Request) {
  const secret = env().CRON_SECRET;
  if (!secret) return Response.json({ error: 'Alerts and scheduled reports are not configured.' }, { status: 503 });
  const supplied = Buffer.from(request.headers.get('authorization') ?? ''), expected = Buffer.from(`Bearer ${secret}`);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return Response.json({ error: 'Unauthorized.' }, { status: 401 });
  const start = Date.now();
  const result = await runMonitoring();
  console.info(JSON.stringify({ event: 'monitoring_run', ms: Date.now() - start, errors: result.errors,
    failed: result.emails.failed, retrying: result.emails.retrying, deferred: result.alerts.deferred + result.budgets.deferred }));
  return Response.json(result, { status: result.errors ? 500 : 200 });
}
