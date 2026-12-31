import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { decryptSecret } from '@/lib/crypto';
import { applyPlanToPrincipal } from '@/lib/billing/plans';
import { createTenantRuntime } from '@/lib/runtime/runtime';
import { message, sampleMessage, slackUrl } from '@adport/integrations/slack';

export function configured() {
  const e = env();
  return !!(e.SLACK_CLIENT_ID && e.SLACK_CLIENT_SECRET && e.SLACK_SIGNING_SECRET && e.CRON_SECRET);
}

export interface Install {
  id: string; organizationId: string; installedBy: string; encryptedWebhook: string;
  currency: string | null; threshold: string | null;
}

export async function sendSlack(url: string, payload: unknown) {
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (!response.ok) throw Error('Slack delivery failed');
}

export async function deliver(row: Install, period: 'today' | 'yesterday' | 'sample', reply?: string) {
  const principal = await applyPlanToPrincipal({ organizationId: row.organizationId, userId: row.installedBy, scopes: ['tools:read'] });
  if (!['owner','admin'].includes(principal.role ?? '') || !principal.scopes.includes('tools:read')) throw Error('Access revoked');
  let payload: ReturnType<typeof message>;
  if (period === 'sample') {
    if (!reply) throw new Error('Sample reports require a private response URL');
    payload = sampleMessage(env().ADPORT_CLOUD_BASE_URL);
  } else {
    const runtime = await createTenantRuntime(principal, { surface: 'api' });
    const result = await runtime.registry.call('report', { level: 'account', date_range: period, limit: 1000,
      continue_on_error: true, metrics: ['spend','conversions','conversion_value','roas'] }, runtime.ctx);
    payload = message(result, { currency: row.currency, threshold: row.threshold === null ? null : Number(row.threshold) }, env().ADPORT_CLOUD_BASE_URL);
  }
  // A disconnect or permissions change during a slow provider read must cancel delivery.
  const [active] = await db()`select 1 from private.slack_reports s join private.project_memberships m
    on m.organization_id = s.organization_id and m.user_id = s.installed_by
    join public.organizations o on o.id = s.organization_id
    where s.id = ${row.id} and m.role in ('owner','admin') and o.archived_at is null`;
  if (!active) throw Error('Disconnected');
  if (reply) return sendSlack(slackUrl('commands').parse(reply), { ...payload, response_type: 'ephemeral' });
  const hook = decryptSecret<string>(row.encryptedWebhook, 'slack:' + row.id);
  await sendSlack(slackUrl('services').parse(hook), payload);
}
