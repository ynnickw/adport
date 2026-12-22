import 'server-only';
import { randomUUID } from 'node:crypto';
import type { DateRange, MetricName, Report, ReportRow } from '@adport/core';
import { db } from '@/lib/db';
import { getOrganizationEntitlement } from '../billing/plans';
import { canonicalAccountId } from '../connections/account-scope';
import { describeProviderError } from '../connections/provider-errors';
import { compareAccounts } from '../dashboard/comparison';
import { customerEmailReady } from '../email/send';
import { createTenantRuntime } from '../runtime/runtime';
import { manageUrl, unsubscribeUrl } from './links';
import { alertMessage, failingMessage, reportMessage, type ReportAccountResult } from './messages';
import { isMoney } from './options';
import { enqueueEmail, pruneMonitoring, sendDueEmails, type OutboxResult } from './outbox';
import { alertRange, evaluateAlert, nextCheck, nextRun, reportPeriod, requiredMetrics, transition, type Evaluation } from './rules';
import { availableAccounts, overPlanLimit, projectMembers, type AlertRule, type AvailableAccount, type ReportSchedule } from './store';

const CONCURRENCY = 4;
const READ_TIMEOUT_MS = 45_000;
/** One large or slow project must not use up everyone's run. */
const PROJECT_BUDGET_MS = 90_000;
const ROW_LIMIT = 1000;
const MAX_REPORT_ATTEMPTS = 3;
const REPORT_METRICS: MetricName[] = ['spend', 'clicks', 'conversions'];

type Reader = (provider: string, query: { accountId: string; level: 'account' | 'campaign'; metrics: MetricName[]; dateRange: DateRange }) => Promise<Report>;
type FailureKind = 'access' | 'rate_limit' | 'temporary';
export interface MonitoringResult { alerts: { checked: number; failed: number; deferred: number }; reports: { sent: number; retrying: number }; emails: OutboxResult; errors: number }

class ReadFailure extends Error {
  constructor(message: string, readonly kind: FailureKind) { super(message); }
}

function classify(error: unknown, provider: string): ReadFailure {
  if (error instanceof ReadFailure) return error;
  const raw = error instanceof Error ? error.message : String(error);
  const kind: FailureKind = /\b429\b|rate.?limit|too many requests|quota|resource_exhausted/i.test(raw) ? 'rate_limit'
    : /\b40[13]\b|invalid_grant|expired|revoked|permission|not connected/i.test(raw) ? 'access' : 'temporary';
  // Never log account data or upstream bodies. They can contain customer details.
  console.error('Monitoring read failed', { provider, kind });
  return new ReadFailure(describeProviderError(error, provider).replace(/ Retry in a moment\.$/, '').slice(0, 500), kind);
}

/** Read-only by construction: this principal has no write scope and only the report call is exposed. */
async function projectReader(projectId: string): Promise<Reader> {
  const runtime = await createTenantRuntime({ organizationId: projectId, scopes: ['tools:read'] }, { surface: 'dashboard' });
  return async (provider, { accountId, ...query }) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        runtime.ctx.providers.get(provider).report({ ...query, accountIds: [accountId], limit: ROW_LIMIT }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ReadFailure('The platform did not respond in time.', 'temporary')), READ_TIMEOUT_MS); }),
      ]);
    } finally { clearTimeout(timer); }
  };
}

const findAccount = (accounts: AvailableAccount[], provider: string, id: string) =>
  accounts.find(account => account.provider === provider && canonicalAccountId(provider, account.accountId) === canonicalAccountId(provider, id));

async function pool(deadline: number, work: () => Promise<boolean>): Promise<number> {
  let errors = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (Date.now() < deadline) {
      try { if (!await work()) return; }
      catch (error) { errors++; console.error('Monitoring step failed', { name: error instanceof Error ? error.name : 'unknown' }); }
    }
  }));
  return errors;
}

/**
 * Claim every due alert of one project, so equal alerts share a read and one
 * worker sees all rejections of a platform. Two overlapping runs can never hold
 * the same rule. An abandoned claim expires after ten minutes.
 */
async function claimAlerts(token: string): Promise<AlertRule[]> {
  return db().begin(async sql => {
    // Without this, two workers would split one project's alerts between them.
    await sql`select pg_advisory_xact_lock(hashtextextended('adport:monitoring:claim-alerts', 0))`;
    return sql<AlertRule[]>`
      with target as (
        select rule.organization_id from private.alert_rules rule
        join public.organizations project on project.id = rule.organization_id and project.archived_at is null
        where rule.enabled and rule.next_check_at <= now() and (rule.claimed_until is null or rule.claimed_until < now())
        order by rule.next_check_at, rule.id limit 1 for update of rule skip locked
      ), due as (
        select rule.id from private.alert_rules rule where rule.organization_id = (select organization_id from target)
          and rule.enabled and rule.next_check_at <= now() and (rule.claimed_until is null or rule.claimed_until < now())
        for update skip locked
      )
      update private.alert_rules rule set claim_token = ${token}, claimed_until = now() + interval '10 minutes' from due where rule.id = due.id
      returning rule.id, rule.organization_id, rule.name, rule.provider, rule.account_id, rule.campaign_id, rule.campaign_name, rule.metric, rule.condition,
        rule.threshold, rule.minimum_spend, rule.time_window, rule.conversion_delay_days, rule.time_zone, rule.recipient_ids, rule.enabled, rule.currency`;
  });
}

async function parkAlert(rule: AlertRule, token: string, status: 'plan_limit' | 'account_unavailable' | 'no_recipients', next: Date): Promise<void> {
  await db()`update private.alert_rules set status = ${status}, status_detail = null, next_check_at = ${next}, claim_token = null, claimed_until = null
    where id = ${rule.id} and claim_token = ${token}`;
}

/** A failed read changes nothing about the incident: it neither triggers nor recovers. */
async function recordFailure(rule: AlertRule, token: string, detail: string, checkEveryHours: number): Promise<void> {
  await db().begin(async sql => {
    const [row] = await sql<Array<{ failureCount: number }>>`select failure_count from private.alert_rules where id = ${rule.id} and claim_token = ${token} for update`;
    if (!row) return;
    await sql`update private.alert_rules set status = 'error', status_detail = ${detail.slice(0, 500)}, failure_count = failure_count + 1,
      failing_since = coalesce(failing_since, now()), next_check_at = ${nextCheck(new Date(), checkEveryHours, row.failureCount + 1)},
      claim_token = null, claimed_until = null where id = ${rule.id}`;
  });
}

interface ProjectContext { id: string; name: string; accounts: AvailableAccount[]; memberIds: Set<string>; emailReady: boolean }

async function projectContext(id: string): Promise<ProjectContext> {
  const [accounts, members, [project]] = await Promise.all([
    availableAccounts(id), projectMembers(id), db()<Array<{ name: string }>>`select name from public.organizations where id = ${id}`,
  ]);
  return { id, name: project?.name ?? 'your project', accounts, memberIds: new Set(members.map(member => member.userId)), emailReady: customerEmailReady() };
}

/** Store the outcome, the incident change and its emails in one transaction, so a crash can neither lose nor repeat a notice. */
export async function recordEvaluation(rule: AlertRule, token: string, evaluation: Evaluation, input: {
  range: DateRange; currency: string | null; project: Pick<ProjectContext, 'name' | 'memberIds' | 'emailReady'>; accountName: string; checkEveryHours: number; now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date(), { range, currency } = input;
  await db().begin(async sql => {
    // The claim is cleared by any edit, so a result for an outdated condition is dropped here.
    const [current] = await sql<Array<{ conditionChangedAt: Date }>>`select condition_changed_at from private.alert_rules
      where id = ${rule.id} and claim_token = ${token} and enabled for update`;
    if (!current) return;
    const [open] = await sql<Array<{ id: string; rangeStart: string; notifiedAt: Date | null }>>`
      select id, range_start::text, notified_at from private.alert_incidents where alert_rule_id = ${rule.id} and resolved_at is null`;
    const [lastNotice] = await sql<Array<{ notifiedAt: Date; rangeStart: string }>>`
      select notified_at, range_start::text from private.alert_incidents
      where alert_rule_id = ${rule.id} and notified_at is not null and opened_at >= ${current.conditionChangedAt} order by notified_at desc limit 1`;
    const change = transition({ window: rule.timeWindow, range, evaluation, open: open ?? null, lastNotice: lastNotice ?? null, now });
    if (open && change.close) await sql`update private.alert_incidents set resolved_at = ${now}, resolution = ${change.close},
      resolved_value = ${change.close === 'recovered' ? evaluation.value : null} where id = ${open.id}`;
    let incidentId = change.close ? undefined : open?.id;
    if (change.open) {
      const [created] = await sql<Array<{ id: string }>>`insert into private.alert_incidents
        (alert_rule_id, organization_id, opened_at, opened_value, range_start, range_end)
        values (${rule.id}, ${rule.organizationId}, ${now}, ${evaluation.value}, ${range.start}, ${range.end}) returning id`;
      incidentId = created!.id;
    }
    const about = change.email === 'recovered' ? open!.id : incidentId;
    if (change.email && about && input.project.emailReady) {
      let queued = false;
      for (const userId of rule.recipientIds.filter(id => input.project.memberIds.has(id))) {
        queued = await enqueueEmail(sql, {
          organizationId: rule.organizationId, userId, alertRuleId: rule.id, kind: `alert_${change.email}`, dedupeKey: `alert_${change.email}:${about}:${userId}`,
          accounts: [{ provider: rule.provider, accountId: rule.accountId }],
          message: alertMessage(change.email, { rule, projectName: input.project.name, accountName: input.accountName, currency, value: evaluation.value,
            detail: evaluation.detail, range, links: { manage: manageUrl(rule.organizationId, 'alert', rule.id), unsubscribe: unsubscribeUrl('alert', rule.id, userId) } }),
        }) || queued;
      }
      if (queued && change.email === 'triggered') await sql`update private.alert_incidents set notified_at = ${now} where id = ${about}`;
    }
    const status = evaluation.state === 'breach' ? 'triggered' : evaluation.state;
    await sql`update private.alert_rules set status = ${status}, status_detail = ${evaluation.detail ?? null}, last_value = ${evaluation.value},
      currency = coalesce(currency, ${currency}), range_start = ${range.start}, range_end = ${range.end}, last_checked_at = ${now},
      failing_since = null, failure_count = 0, failure_notified_at = null, next_check_at = ${nextCheck(now, input.checkEveryHours)},
      claim_token = null, claimed_until = null where id = ${rule.id}`;
  });
}

function rowsCurrency(rule: AlertRule, rows: ReportRow[], account: AvailableAccount): string | null {
  const reported = new Set(rows.flatMap(row => row.currency && /^[A-Z]{3}$/.test(row.currency) ? [row.currency] : []));
  if (reported.size > 1) throw new ReadFailure('The platform reported more than one currency. Amounts in different currencies cannot be added.', 'temporary');
  const currency = [...reported][0] ?? (account.currency && /^[A-Z]{3}$/.test(account.currency) ? account.currency : null);
  if ((isMoney(rule.metric) || rule.minimumSpend) && rule.currency && currency && rule.currency !== currency) {
    throw new ReadFailure(`The account now reports in ${currency}, but this alert is set in ${rule.currency}. Edit the alert to confirm its amounts.`, 'temporary');
  }
  return currency;
}

async function checkProject(token: string, rules: AlertRule[], runDeadline: number, result: MonitoringResult['alerts']): Promise<void> {
  const deadline = Math.min(runDeadline, Date.now() + PROJECT_BUDGET_MS), projectId = rules[0]!.organizationId;
  const [project, { plan }] = await Promise.all([projectContext(projectId), getOrganizationEntitlement(projectId)]);
  const waiting = await overPlanLimit('alerts', projectId, plan.maxAlerts), now = new Date(), regular = nextCheck(now, plan.alertCheckHours);
  const groups = new Map<string, { rules: AlertRule[]; account: AvailableAccount; range: DateRange; metrics: MetricName[]; level: 'account' | 'campaign' }>();
  for (const rule of rules) {
    const account = findAccount(project.accounts, rule.provider, rule.accountId);
    if (waiting.has(rule.id)) { await parkAlert(rule, token, 'plan_limit', regular); continue; }
    if (!account) { await parkAlert(rule, token, 'account_unavailable', nextCheck(now, 1)); continue; }
    if (!rule.recipientIds.some(id => project.memberIds.has(id))) { await parkAlert(rule, token, 'no_recipients', regular); continue; }
    const range = alertRange(rule.timeWindow, rule.conversionDelayDays, now, rule.timeZone), metrics = requiredMetrics(rule.metric, rule.minimumSpend);
    const level = rule.campaignId === null ? 'account' as const : 'campaign' as const;
    const key = JSON.stringify([rule.provider, account.accountId, level, range, metrics]);
    const group = groups.get(key);
    if (group) group.rules.push(rule); else groups.set(key, { rules: [rule], account, range, metrics, level });
  }
  let reader: Reader | undefined, readerFailure: ReadFailure | undefined;
  /** After a rejected grant or a rate limit, more calls to that platform would only make it worse. */
  const blocked = new Map<string, ReadFailure>();
  for (const { rules: members, account, range, metrics, level } of groups.values()) {
    if (Date.now() > deadline) {
      await db()`update private.alert_rules set claim_token = null, claimed_until = null, next_check_at = now() + interval '5 minutes'
        where claim_token = ${token} and id = any(${members.map(rule => rule.id)}::uuid[])`;
      result.deferred += members.length; continue;
    }
    let report: Report | undefined, failure = readerFailure ?? blocked.get(account.provider);
    if (!failure) {
      try {
        try { reader ??= await projectReader(projectId); } catch (error) { readerFailure = classify(error, account.provider); throw readerFailure; }
        report = await reader(account.provider, { accountId: account.accountId, level, metrics, dateRange: range });
      } catch (error) {
        failure = classify(error, account.provider);
        if (failure.kind !== 'temporary') blocked.set(account.provider, failure);
      }
    }
    for (const rule of members) {
      try {
        if (!report) throw failure!;
        const target = canonicalAccountId(rule.provider, rule.accountId);
        const rows = report.rows.filter(row => canonicalAccountId(row.provider, row.accountId) === target && (rule.campaignId === null || row.entity.id === rule.campaignId));
        if (report.truncated && (rule.campaignId === null || !rows.length)) throw new ReadFailure('The account has more data than one check can read, so the result would be incomplete.', 'temporary');
        await recordEvaluation(rule, token, evaluateAlert(rule, rows), { range, currency: rowsCurrency(rule, rows, account), project, accountName: account.name, checkEveryHours: plan.alertCheckHours });
        result.checked++;
      } catch (error) {
        if (!(error instanceof ReadFailure)) throw error;
        await recordFailure(rule, token, error.message, plan.alertCheckHours);
        result.failed++;
      }
    }
  }
  if (project.emailReady) await notifyFailing(project);
}

/** One email per platform once checks have failed for a day, not one per alert or per hour. */
export async function notifyFailing(project: ProjectContext): Promise<void> {
  await db().begin(async sql => {
    const rows = await sql<Array<{ id: string; name: string; provider: string; accountId: string; statusDetail: string | null; recipientIds: string[] }>>`
      select id, name, provider, account_id, status_detail, recipient_ids from private.alert_rules
      where organization_id = ${project.id} and enabled and status = 'error' and failing_since < now() - interval '24 hours' and failure_notified_at is null
      order by provider, created_at for update skip locked`;
    for (const provider of new Set(rows.map(row => row.provider))) {
      const failing = rows.filter(row => row.provider === provider);
      for (const userId of new Set(failing.flatMap(row => row.recipientIds).filter(id => project.memberIds.has(id)))) {
        const own = failing.filter(row => row.recipientIds.includes(userId));
        await enqueueEmail(sql, {
          organizationId: project.id, userId, kind: 'checks_failing', dedupeKey: `checks_failing:${project.id}:${provider}:${userId}:${new Date().toISOString().slice(0, 10)}`,
          accounts: [...new Set(own.map(row => row.accountId))].map(accountId => ({ provider, accountId })),
          message: failingMessage({ projectName: project.name, provider, reason: own[0]!.statusDetail ?? 'The platform could not be read.', alerts: own.map(row => row.name), links: { manage: manageUrl(project.id) } }),
        });
      }
    }
    if (rows.length) await sql`update private.alert_rules set failure_notified_at = now() where id = any(${rows.map(row => row.id)}::uuid[])`;
  });
}

type ClaimedSchedule = ReportSchedule & { nextRunAt: Date; attempts: number };

async function claimSchedule(token: string): Promise<ClaimedSchedule | undefined> {
  const [row] = await db()<ClaimedSchedule[]>`
    with due as (
      select schedule.id from private.report_schedules schedule
      join public.organizations project on project.id = schedule.organization_id and project.archived_at is null
      where schedule.enabled and coalesce(schedule.retry_at, schedule.next_run_at) <= now() and (schedule.claimed_until is null or schedule.claimed_until < now())
      order by coalesce(schedule.retry_at, schedule.next_run_at), schedule.id limit 1 for update of schedule skip locked
    )
    update private.report_schedules schedule set claim_token = ${token}, claimed_until = now() + interval '10 minutes' from due where schedule.id = due.id
    returning schedule.id, schedule.organization_id, schedule.name, schedule.frequency, schedule.weekday, schedule.day_of_month, schedule.hour, schedule.time_zone,
      schedule.provider, schedule.account_id, schedule.recipient_ids, schedule.enabled, schedule.next_run_at, schedule.attempts`;
  return row;
}

async function advance(schedule: ClaimedSchedule, token: string, status: 'plan_limit' | 'account_unavailable' | 'no_recipients'): Promise<void> {
  await db()`update private.report_schedules set status = ${status}, status_detail = null, next_run_at = ${nextRun(schedule, new Date())},
    retry_at = null, attempts = 0, claim_token = null, claimed_until = null where id = ${schedule.id} and claim_token = ${token}`;
}

async function produceReport(schedule: ClaimedSchedule, token: string, runDeadline: number, result: MonitoringResult['reports']): Promise<void> {
  const deadline = Math.min(runDeadline, Date.now() + PROJECT_BUDGET_MS), projectId = schedule.organizationId;
  const [project, { plan }] = await Promise.all([projectContext(projectId), getOrganizationEntitlement(projectId)]);
  if ((await overPlanLimit('scheduled_reports', projectId, plan.maxScheduledReports)).has(schedule.id)) return advance(schedule, token, 'plan_limit');
  const accounts = schedule.provider ? [findAccount(project.accounts, schedule.provider, schedule.accountId!)].filter(account => account !== undefined) : project.accounts;
  if (!accounts.length) return advance(schedule, token, 'account_unavailable');
  const recipients = schedule.recipientIds.filter(id => project.memberIds.has(id));
  if (!recipients.length) return advance(schedule, token, 'no_recipients');
  // The email sender is checked first, so an unconfigured instance does not spend platform quota on reports nobody gets.
  if (!project.emailReady) {
    await db()`update private.report_schedules set status = 'error', status_detail = 'Email delivery is not set up yet.', next_run_at = ${nextRun(schedule, new Date())},
      retry_at = null, attempts = 0, claim_token = null, claimed_until = null where id = ${schedule.id} and claim_token = ${token}`;
    return;
  }

  const periods = reportPeriod(schedule.frequency, schedule.nextRunAt, schedule.timeZone);
  const before: ReportRow[] = [], after: ReportRow[] = [], outcomes: Array<ReportAccountResult & { retry?: boolean }> = [];
  const blocked = new Map<string, ReadFailure>(), queue = [...accounts];
  let reader: Reader | undefined, setupFailure: ReadFailure | undefined;
  try { reader = await projectReader(projectId); } catch (error) { setupFailure = classify(error, accounts[0]!.provider); }
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let account = queue.shift(); account; account = queue.shift()) {
      const { provider, accountId, name, currency } = account;
      try {
        const stopped = setupFailure ?? blocked.get(provider);
        if (stopped) throw stopped;
        if (Date.now() > deadline) throw new ReadFailure('There was not enough time to read this account.', 'temporary');
        const query = { accountId, level: 'campaign' as const, metrics: REPORT_METRICS };
        const current = await reader!(provider, { ...query, dateRange: periods.after }), previous = await reader!(provider, { ...query, dateRange: periods.before });
        // A partial campaign list would produce totals that look real but are too low.
        if (current.truncated || previous.truncated) throw new ReadFailure('This account has too many campaigns for an emailed report. Open Reports instead.', 'access');
        const own = (rows: ReportRow[]) => rows.filter(row => canonicalAccountId(row.provider, row.accountId) === canonicalAccountId(provider, accountId))
          .map(row => ({ ...row, accountId, ...(row.currency || !currency ? {} : { currency }) }));
        after.push(...own(current.rows)); before.push(...own(previous.rows));
        outcomes.push({ provider, accountId, name });
      } catch (error) {
        const failure = classify(error, provider);
        if (failure.kind !== 'temporary') blocked.set(provider, blocked.get(provider) ?? failure);
        outcomes.push({ provider, accountId, name, error: failure.message, retry: failure.kind !== 'access' });
      }
    }
  }));
  const failures = outcomes.filter(outcome => outcome.error);
  if (failures.some(outcome => outcome.retry) && schedule.attempts + 1 < MAX_REPORT_ATTEMPTS) {
    await db()`update private.report_schedules set status = 'error', status_detail = ${`${failures.length} of ${outcomes.length} accounts could not be read. Trying again within the hour.`},
      attempts = attempts + 1, retry_at = ${nextCheck(new Date(), 1)}, claim_token = null, claimed_until = null where id = ${schedule.id} and claim_token = ${token}`;
    result.retrying++; return;
  }
  const order = new Map(accounts.map((account, index) => [`${account.provider}:${account.accountId}`, index]));
  const position = (provider: string, id: string) => order.get(`${provider}:${id}`) ?? 0;
  const groups = compareAccounts(before, after).sort((a, b) => position(a.provider, a.account) - position(b.provider, b.account));
  outcomes.sort((a, b) => position(a.provider, a.accountId) - position(b.provider, b.accountId));
  await db().begin(async sql => {
    const [current] = await sql`select 1 from private.report_schedules where id = ${schedule.id} and claim_token = ${token} and enabled for update`;
    if (!current) return;
    const ongoing = await sql<Array<{ name: string }>>`select rule.name from private.alert_rules rule
      join private.alert_incidents incident on incident.alert_rule_id = rule.id and incident.resolved_at is null
      where rule.organization_id = ${projectId} and rule.enabled
        and (${schedule.provider}::text is null or rule.provider = ${schedule.provider} and rule.account_id = ${schedule.accountId}) order by incident.opened_at`;
    for (const userId of recipients) await enqueueEmail(sql, {
      organizationId: projectId, userId, reportScheduleId: schedule.id, kind: 'report', dedupeKey: `report:${schedule.id}:${schedule.nextRunAt.toISOString()}:${userId}`,
      accounts: accounts.map(({ provider, accountId }) => ({ provider, accountId })),
      message: reportMessage({ name: schedule.name, projectName: project.name, frequency: schedule.frequency, timeZone: schedule.timeZone, periods, groups, accounts: outcomes,
        ongoing: ongoing.map(rule => rule.name), links: { manage: manageUrl(projectId, 'report', schedule.id), unsubscribe: unsubscribeUrl('report', schedule.id, userId) } }),
    });
    await sql`update private.report_schedules set status = ${failures.length ? 'partial' : 'sent'},
      status_detail = ${failures.length ? `${failures.length} of ${outcomes.length} accounts could not be read.` : null}, last_run_at = now(),
      next_run_at = ${nextRun(schedule, new Date())}, retry_at = null, attempts = 0, claim_token = null, claimed_until = null where id = ${schedule.id}`;
  });
  result.sent++;
}

/** One bounded pass. Safe to repeat or overlap: unfinished work stays due for the next one. */
export async function runMonitoring(budgetMs = 270_000): Promise<MonitoringResult> {
  const start = Date.now();
  const result: MonitoringResult = { alerts: { checked: 0, failed: 0, deferred: 0 }, reports: { sent: 0, retrying: 0 }, emails: { sent: 0, skipped: 0, failed: 0, retrying: 0 }, errors: 0 };
  const send = async (deadline: number) => {
    const sent = await sendDueEmails(deadline);
    for (const key of ['sent', 'skipped', 'failed', 'retrying'] as const) result.emails[key] += sent[key];
  };
  const alertDeadline = start + budgetMs * 0.45, reportDeadline = start + budgetMs * 0.75;
  result.errors += await pool(alertDeadline, async () => {
    const token = randomUUID(), rules = await claimAlerts(token);
    if (!rules.length) return false;
    await checkProject(token, rules, alertDeadline, result.alerts);
    return true;
  });
  // Alerts are time-sensitive, so they leave before any report is built.
  await send(start + budgetMs * 0.55);
  result.errors += await pool(reportDeadline, async () => {
    const token = randomUUID(), schedule = await claimSchedule(token);
    if (!schedule) return false;
    await produceReport(schedule, token, reportDeadline, result.reports);
    return true;
  });
  await send(start + budgetMs);
  await pruneMonitoring();
  return result;
}
