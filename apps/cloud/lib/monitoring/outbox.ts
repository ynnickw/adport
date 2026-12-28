import 'server-only';
import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import { db } from '@/lib/db';
import { emailReady, sendEmail } from '../email/send';
import { withEmailLogos } from './email-logos';
import type { MonitoringMessage } from './messages';

const MAX_ATTEMPTS = 5;
/** An alert or report from yesterday is stale. The next check or report replaces it. */
const EXPIRY_HOURS = 23;
/** Stay well below the SES sending rate, which other apps in the same AWS account share. */
const PACE_MS = 200;

interface EmailAccount { provider: string; accountId: string }

export async function enqueueEmail(sql: postgres.TransactionSql, email: {
  organizationId: string; userId: string; dedupeKey: string;
  kind: 'alert_triggered' | 'alert_recovered' | 'checks_failing' | 'report' | 'budget_over_pace' | 'budget_under_pace' | 'budget_exceeded' | 'budget_failing';
  alertRuleId?: string; reportScheduleId?: string; projectBudgetId?: string; accounts: EmailAccount[]; message: MonitoringMessage;
}): Promise<boolean> {
  const rows = await sql`insert into private.monitoring_emails
    (organization_id, user_id, alert_rule_id, report_schedule_id, project_budget_id, kind, dedupe_key, accounts, message)
    values (${email.organizationId}, ${email.userId}, ${email.alertRuleId ?? null}, ${email.reportScheduleId ?? null}, ${email.projectBudgetId ?? null}, ${email.kind},
      ${email.dedupeKey}, ${sql.json(email.accounts as never)}, ${sql.json(email.message as never)})
    on conflict (dedupe_key) do nothing returning id`;
  return rows.length === 1;
}

interface ClaimedEmail { id: string; organizationId: string; logoPath: string | null; attempts: number; expired: boolean; message: MonitoringMessage | null; email: string | null }

/**
 * Claim one email and re-check access at the last moment: the person must still
 * be a project member and a recipient, the item must still be on, and every
 * account in the message must still be enabled.
 */
async function claimEmail(token: string): Promise<ClaimedEmail | undefined> {
  const [row] = await db()<ClaimedEmail[]>`
    with due as (
      select id from private.monitoring_emails
      where status = 'pending' and next_attempt_at <= now() and (claimed_until is null or claimed_until < now())
      order by next_attempt_at, id limit 1 for update skip locked
    )
    update private.monitoring_emails item set claim_token = ${token}, claimed_until = now() + interval '2 minutes', attempts = item.attempts + 1
    from due where item.id = due.id
    returning item.id, item.organization_id, (select logo_path from public.organizations where id = item.organization_id) as logo_path,
      item.attempts, item.message, item.created_at < now() - make_interval(hours => ${EXPIRY_HOURS}) as expired, (
      select member.email from private.organization_member_directory(item.organization_id) member
      join public.organizations project on project.id = item.organization_id and project.archived_at is null
      where member.user_id = item.user_id
        and (item.alert_rule_id is null or exists (select 1 from private.alert_rules rule
          where rule.id = item.alert_rule_id and rule.enabled and item.user_id = any(rule.recipient_ids)))
        and (item.report_schedule_id is null or exists (select 1 from private.report_schedules schedule
          where schedule.id = item.report_schedule_id and schedule.enabled and item.user_id = any(schedule.recipient_ids)))
        and (item.kind not like 'budget%' or exists (select 1 from private.project_briefs brief
          where brief.organization_id = item.organization_id and item.user_id = any(brief.budget_recipient_ids)))
        and not exists (select 1 from jsonb_array_elements(item.accounts) needed where not exists (
          select 1 from public.organization_ad_accounts account where account.organization_id = item.organization_id
            and account.provider = needed->>'provider' and account.account_id = needed->>'accountId' and account.enabled))
      limit 1) as email`;
  return row;
}

async function finish(id: string, token: string, status: 'sent' | 'failed' | 'skipped', detail: string | null, messageId: string | null = null): Promise<void> {
  await db()`update private.monitoring_emails set status = ${status}, detail = ${detail}, message = null, provider_message_id = ${messageId},
    sent_at = case when ${status} = 'sent' then now() end, claim_token = null, claimed_until = null
    where id = ${id} and claim_token = ${token}`;
}

export interface OutboxResult { sent: number; skipped: number; failed: number; retrying: number }

export async function sendDueEmails(deadline: number): Promise<OutboxResult> {
  const result: OutboxResult = { sent: 0, skipped: 0, failed: 0, retrying: 0 };
  if (!emailReady()) return result;
  while (Date.now() < deadline) {
    const token = randomUUID(), email = await claimEmail(token);
    if (!email) break;
    if (!email.message || !email.email) { await finish(email.id, token, 'skipped', 'The recipient no longer has access, or the item was turned off.'); result.skipped++; continue; }
    if (email.expired) { await finish(email.id, token, 'failed', 'Not delivered within 23 hours.'); result.failed++; continue; }
    const artwork = await withEmailLogos(email.message.html, email.organizationId, email.logoPath, email.message.projectInitial);
    const outcome = await sendEmail({ to: email.email, ...email.message, ...artwork });
    if (outcome.status === 'sent') { await finish(email.id, token, 'sent', null, outcome.id); result.sent++; }
    else if (outcome.status === 'rejected' || email.attempts >= MAX_ATTEMPTS) { await finish(email.id, token, 'failed', outcome.detail); result.failed++; }
    else {
      const wait = 30 * 60_000 * email.attempts;
      await db()`update private.monitoring_emails set detail = ${outcome.detail}, next_attempt_at = ${new Date(Date.now() + wait)}, claim_token = null, claimed_until = null
        where id = ${email.id} and claim_token = ${token}`;
      result.retrying++;
    }
    await new Promise(resolve => setTimeout(resolve, PACE_MS));
  }
  return result;
}

/** Delivery records are only needed for deduplication and support, readings only until their report is sent. */
export async function pruneMonitoring(): Promise<void> {
  await db()`delete from private.report_readings where read_at < now() - interval '1 day'`;
  await db()`delete from private.monitoring_emails where created_at < now() - interval '90 days'`;
  await db()`delete from private.email_notices where created_at < now() - interval '7 days'`;
  await db()`delete from private.alert_incidents where resolved_at < now() - interval '400 days'`;
}
