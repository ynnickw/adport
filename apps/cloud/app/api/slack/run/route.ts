import { env } from '@/lib/env';
import { db } from '@/lib/db';
import { safeEqual } from '@/lib/crypto';
import { configured, deliver, type Install } from '@/lib/slack/service';

export const maxDuration = 300;

export async function GET(request: Request) {
  const secret = env().CRON_SECRET;
  if (!secret || !safeEqual(request.headers.get('authorization') ?? '', 'Bearer ' + secret)) return new Response(null, { status: 401 });
  if (!configured()) return new Response(null, { status: 204 });
  // Claim once per UTC day before sending. Do not repeat ambiguous webhook deliveries.
  const rows = await db()<Install[]>`
    with due as (
      select s.id from private.slack_reports s join public.organizations o on o.id = s.organization_id
      where o.archived_at is null and s.last_daily is distinct from (now() at time zone 'UTC')::date
      order by s.last_daily nulls first, s.id limit 4 for update of s skip locked
    )
    update private.slack_reports s set last_daily = (now() at time zone 'UTC')::date, delivery_status = 'sending'
      from due where s.id = due.id returning s.*`;
  const results = await Promise.all(rows.map(async row => {
    const status = await deliver(row, 'yesterday').then(() => 'sent', () => 'failed');
    await db()`update private.slack_reports set delivery_status = ${status} where id = ${row.id}`;
    return status;
  }));
  const failed = results.filter(value => value === 'failed').length;
  return Response.json({ attempted: rows.length, failed }, { status: failed ? 502 : 200 });
}
