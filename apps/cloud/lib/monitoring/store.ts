import 'server-only';
import type postgres from 'postgres';
import { AdportError, canonicalAccountId, type AlertSaveInput, type AlertView, type AlertWindow, type MetricName, type ReportFrequency, type ScheduledReportSaveInput, type ScheduledReportView } from '@adport/core';
import { db } from '@/lib/db';
import { HttpError } from '@/lib/http';
import { getDashboardEntitlement, getOrganizationUsage } from '../billing/usage';
import { canWriteOnPlan, getOrganizationEntitlement, type PlanDefinition } from '../billing/plans';
import { PlanLimitError, recommendUpgradePlan } from '../billing/plan-limit';
import { providerLabel, usesAdAccountSlot } from '../connections/providers';
import { emailReady } from '../email/send';
import { lockProjectOrganization } from '../organizations/member-capacity';
import { capturePlanLimitReached } from '../product-analytics/plan-limit-analytics';
import { resolveMembership } from '../repository';
import type { TenantPrincipal } from '../types';
import { alertName, dependsOnConversions, describeCondition, describeSchedule, formatTarget, isMoney, isRatio, namedTarget, reportName, supportsToday, WINDOW_LABELS } from './options';
import { isTimeZone, nextRun } from './rules';

type Sql = postgres.Sql | postgres.TransactionSql;
/** Null means every platform. A narrowed assistant connection never sees or edits the rest. */
export type PlatformScope = readonly string[] | null;
/** Counts enabled and paused items, so automation cannot grow a project without bound on any plan. */
const MAX_ITEMS_PER_PROJECT = 500;

export interface AlertRule {
  id: string; organizationId: string; name: string; provider: string; accountId: string; campaignId: string | null; campaignName: string | null;
  metric: MetricName; condition: 'above' | 'below'; threshold: number; minimumSpend: number | null; timeWindow: AlertWindow;
  conversionDelayDays: number; timeZone: string; recipientIds: string[]; enabled: boolean; currency: string | null;
}
export interface ReportSchedule {
  id: string; organizationId: string; name: string; frequency: ReportFrequency; weekday: number | null; dayOfMonth: number | null;
  hour: number; timeZone: string; provider: string | null; accountId: string | null; recipientIds: string[]; enabled: boolean;
}
export interface AvailableAccount { provider: string; accountId: string; name: string; currency: string | null }
interface Member { userId: string; email: string }

const invalid = (message: string) => new AdportError('INVALID_INPUT', message);

/** Ad accounts that are enabled for this project and whose connection is usable. */
export function availableAccounts(projectId: string, sql: Sql = db()): Promise<AvailableAccount[]> {
  return sql<AvailableAccount[]>`
    select account.provider, account.account_id, account.name, account.currency from public.organization_ad_accounts account
    join public.connections connection on connection.id = account.connection_id
    where account.organization_id = ${projectId} and account.enabled and connection.status = 'connected'
      and connection.account_selection_id is null and private.provider_uses_ad_account_slot(account.provider)
    order by account.provider, account.name, account.account_id`;
}

export function projectMembers(projectId: string, sql: Sql = db()): Promise<Member[]> {
  return sql<Member[]>`select user_id, email from private.organization_member_directory(${projectId})`;
}

/** After a downgrade the oldest enabled items keep running. The others wait. */
export async function overPlanLimit(kind: 'alerts' | 'scheduled_reports', projectId: string, max: number | null, sql: Sql = db()): Promise<Set<string>> {
  if (max === null) return new Set();
  const table = kind === 'alerts' ? sql`private.alert_rules` : sql`private.report_schedules`;
  const rows = await sql<Array<{ id: string; organizationId: string }>>`
    select item.id, item.organization_id from ${table} item
    join public.organizations project on project.id = item.organization_id
    where project.archived_at is null and item.enabled and project.organization_group_id =
      (select organization_group_id from public.organizations where id = ${projectId})
    order by item.created_at, item.id offset ${max}`;
  return new Set(rows.filter(row => row.organizationId === projectId).map(row => row.id));
}

async function enabledCount(kind: 'alerts' | 'scheduled_reports', projectId: string, sql: Sql, exceptId: string | null = null): Promise<number> {
  const table = kind === 'alerts' ? sql`private.alert_rules` : sql`private.report_schedules`;
  const [row] = await sql<Array<{ count: number }>>`
    select count(*)::int as count from ${table} item
    join public.organizations project on project.id = item.organization_id
    where project.archived_at is null and item.enabled and (${exceptId}::uuid is null or item.id <> ${exceptId}::uuid)
      and project.organization_group_id = (select organization_group_id from public.organizations where id = ${projectId})`;
  return row!.count;
}

async function requireCapacity(kind: 'alerts' | 'scheduled_reports', principal: TenantPrincipal, sql: Sql, id: string | null, enabling: boolean): Promise<void> {
  if (!id) {
    const table = kind === 'alerts' ? sql`private.alert_rules` : sql`private.report_schedules`;
    const [row] = await sql<Array<{ count: number }>>`select count(*)::int as count from ${table} where organization_id = ${principal.organizationId}`;
    if (row!.count >= MAX_ITEMS_PER_PROJECT) throw invalid(`A project can hold ${MAX_ITEMS_PER_PROJECT} of these. Delete one you no longer need first.`);
  }
  if (!enabling) return;
  const { plan } = await getOrganizationEntitlement(principal.organizationId, sql);
  const max = kind === 'alerts' ? plan.maxAlerts : plan.maxScheduledReports;
  if (max === null) return;
  const used = await enabledCount(kind, principal.organizationId, sql, id);
  if (used < max) return;
  const noun = kind === 'alerts' ? 'active alert' : 'active scheduled report';
  const error = new PlanLimitError({ kind, currentPlan: plan.name, projectId: principal.organizationId,
    recommendedPlan: recommendUpgradePlan(plan.id, kind === 'alerts' ? { alerts: used + 1 } : { scheduledReports: used + 1 }),
    message: `${plan.name} includes ${max} ${noun}${max === 1 ? '' : 's'} across the organization. Pause one, or compare plans to add more.` });
  capturePlanLimitReached(principal, error.details, principal.apiKeyId ? 'api' : principal.oauthTokenId ? 'mcp' : 'dashboard');
  throw error;
}

export const findAccount = (accounts: AvailableAccount[], provider: string, id: string) =>
  accounts.find(account => account.provider === provider && canonicalAccountId(provider, account.accountId) === canonicalAccountId(provider, id));

export function requireAccount(accounts: AvailableAccount[], provider: string, accountId: string, scope: PlatformScope): AvailableAccount {
  if (scope && !scope.includes(provider)) throw invalid(`This connection cannot use ${providerLabel(provider)}. Change its platform access first.`);
  if (!usesAdAccountSlot(provider)) throw invalid('Choose an ad platform. Analytics and tracking sources are not supported.');
  const account = findAccount(accounts, provider, accountId);
  if (!account) throw invalid(`${providerLabel(provider)} account ${accountId} is not enabled in this project. Use accounts_list to see the available accounts.`);
  return account;
}

function resolveRecipients(emails: string[] | undefined, current: string[] | undefined, principal: TenantPrincipal, members: Member[]): string[] {
  if (emails) return [...new Set(emails.map(email => {
    const member = members.find(item => item.email.toLowerCase() === email.trim().toLowerCase());
    // Performance data only goes to people who can already open this project.
    if (!member) throw invalid(`${email} is not a member of this project. Invite them first, or choose a current member.`);
    return member.userId;
  }))];
  if (current) return current;
  if (principal.userId && members.some(item => item.userId === principal.userId)) return [principal.userId];
  throw invalid('Set recipients. This connection is not linked to a person, so there is no default.');
}

export function requireTimeZone(value: string): string {
  if (!isTimeZone(value)) throw invalid(`"${value}" is not a known time zone. Use an IANA name such as "Europe/Berlin".`);
  return value;
}

const alertColumns = (sql: Sql) => sql`id, organization_id, name, provider, account_id, campaign_id, campaign_name, metric, condition, threshold,
  minimum_spend, time_window, conversion_delay_days, time_zone, recipient_ids, enabled, currency`;
const scheduleColumns = (sql: Sql) => sql`id, organization_id, name, frequency, weekday, day_of_month, hour, time_zone, provider, account_id, recipient_ids, enabled`;

export async function findAlert(projectId: string, id: string, scope: PlatformScope, sql: Sql = db()): Promise<AlertRule> {
  const [rule] = await sql<AlertRule[]>`select ${alertColumns(sql)} from private.alert_rules where id = ${id} and organization_id = ${projectId}`;
  if (!rule || scope && !scope.includes(rule.provider)) throw invalid('Alert not found in this project.');
  return rule;
}
export async function findSchedule(projectId: string, id: string, scope: PlatformScope, sql: Sql = db()): Promise<ReportSchedule> {
  const [schedule] = await sql<ReportSchedule[]>`select ${scheduleColumns(sql)} from private.report_schedules where id = ${id} and organization_id = ${projectId}`;
  if (!schedule || scope && (!schedule.provider || !scope.includes(schedule.provider))) throw invalid('Scheduled report not found in this project.');
  return schedule;
}

/** Merge a partial request with the stored rule and check every value. Used for the preview and again when it is applied. */
export async function resolveAlert(principal: TenantPrincipal, input: AlertSaveInput, scope: PlatformScope, sql: Sql = db()) {
  const projectId = principal.organizationId;
  const existing = input.alert_id ? await findAlert(projectId, input.alert_id, scope, sql) : null;
  const missing = (['provider', 'ad_account_id', 'metric', 'condition', 'threshold', 'time_zone'] as const).filter(key => input[key] === undefined);
  // A guessed time zone would count a day as complete while the ad account is still spending in it.
  if (!existing && missing.length) throw invalid(`A new alert needs ${missing.join(', ')}.`);
  const provider = input.provider ?? existing!.provider, requested = input.ad_account_id ?? existing!.accountId;
  const moved = existing && (provider !== existing.provider || canonicalAccountId(provider, requested) !== canonicalAccountId(provider, existing.accountId));
  if (moved && input.campaign_id === undefined) throw invalid('Set campaign_id too when you change the account. Use null for the whole account.');
  const enabled = input.enabled ?? existing?.enabled ?? true;
  // Pausing or renaming stays possible after an account was disabled.
  const needsAccount = !existing || moved || enabled && !existing.enabled;
  const accounts = await availableAccounts(projectId, sql);
  const account = needsAccount ? requireAccount(accounts, provider, requested, scope) : findAccount(accounts, provider, requested);
  const accountCurrency = account?.currency && /^[A-Z]{3}$/.test(account.currency) ? account.currency : null;
  // Whoever sets an amount means the currency the account has now.
  const amountSet = input.threshold !== undefined || input.minimum_spend !== undefined;
  const metric = input.metric ?? existing!.metric, condition = input.condition ?? existing!.condition, threshold = input.threshold ?? existing!.threshold;
  const timeWindow = input.window ?? existing?.timeWindow ?? '7_days';
  if (timeWindow === 'today' && !supportsToday(metric, condition)) {
    throw invalid('"today" is still incomplete, so it only supports spend, clicks, impressions, conversions or conversion value going above a threshold. Choose completed days instead.');
  }
  if (condition === 'below' && threshold === 0) throw invalid('No value is below 0. Choose a higher threshold.');
  if (input.minimum_spend && !isRatio(metric)) throw invalid('minimum_spend only applies to CPA, ROAS, CTR, CPC and CPM.');
  const campaignId = input.campaign_id === undefined ? existing?.campaignId ?? null : input.campaign_id;
  const members = await projectMembers(projectId, sql);
  const rule: Omit<AlertRule, 'id' | 'organizationId'> = {
    provider, accountId: account?.accountId ?? existing!.accountId, campaignId,
    campaignName: !campaignId ? null : input.campaign_name ?? (campaignId === existing?.campaignId ? existing.campaignName : null),
    metric, condition, threshold, timeWindow,
    minimumSpend: isRatio(metric) ? (input.minimum_spend === undefined ? existing?.minimumSpend ?? null : input.minimum_spend || null) : null,
    conversionDelayDays: timeWindow === 'today' ? 0
      : input.conversion_delay_days ?? (existing && existing.timeWindow !== 'today' ? existing.conversionDelayDays : dependsOnConversions(metric) ? 1 : 0),
    timeZone: requireTimeZone(input.time_zone ?? existing!.timeZone),
    recipientIds: resolveRecipients(input.recipients, existing?.recipientIds, principal, members), enabled,
    currency: needsAccount ? accountCurrency : (amountSet ? accountCurrency : null) ?? existing.currency,
    name: '',
  };
  const named = existing ? namedTarget(existing.name, existing) : '';
  const target = existing && !moved && campaignId === existing.campaignId ? named : rule.campaignName ?? account?.name ?? rule.accountId;
  // An automatic name follows the condition. A chosen one stays.
  rule.name = input.name ?? (named === undefined ? existing!.name : alertName(target!, rule));
  const same = <K extends keyof typeof rule>(...keys: K[]) => existing !== null && keys.every(key => existing[key] === rule[key]);
  const conditionChanged = !same('provider', 'accountId', 'campaignId', 'metric', 'condition', 'threshold', 'timeWindow', 'conversionDelayDays', 'minimumSpend', 'timeZone', 'currency');
  return { existing, rule, conditionChanged, emails: emailsOf(rule.recipientIds, members), accountName: account?.name ?? rule.accountId };
}

export const emailsOf = (ids: readonly string[], members: Member[]) => ids.flatMap(id => members.find(member => member.userId === id)?.email ?? []);

export async function requireEditor(principal: TenantPrincipal, sql: Sql): Promise<void> {
  if (!principal.userId) return;
  const { role } = await resolveMembership(principal.userId, principal.organizationId, sql);
  if (role === 'viewer') throw new HttpError('Project write access required.', 403);
}

async function closeIncident(sql: Sql, ruleId: string, resolution: 'rule_changed' | 'paused'): Promise<void> {
  await sql`update private.alert_incidents set resolved_at = now(), resolution = ${resolution} where alert_rule_id = ${ruleId} and resolved_at is null`;
  await sql`update private.monitoring_emails set status = 'skipped', detail = 'The alert was changed or paused.', message = null
    where alert_rule_id = ${ruleId} and status = 'pending'`;
}

export async function saveAlert(principal: TenantPrincipal, input: AlertSaveInput, scope: PlatformScope = null): Promise<{ id: string; created: boolean; summary: string }> {
  return db().begin(async sql => {
    await lockProjectOrganization(principal.organizationId, sql);
    await requireEditor(principal, sql);
    const { existing, rule, conditionChanged } = await resolveAlert(principal, input, scope, sql);
    await requireCapacity('alerts', principal, sql, existing?.id ?? null, rule.enabled && !existing?.enabled);
    const summary = `${existing ? 'Updated' : 'Created'} alert "${rule.name}"`;
    if (!existing) {
      const [row] = await sql<Array<{ id: string }>>`insert into private.alert_rules
        (organization_id, created_by, name, provider, account_id, campaign_id, campaign_name, metric, condition, threshold, minimum_spend,
         time_window, conversion_delay_days, time_zone, recipient_ids, enabled, currency)
        values (${principal.organizationId}, ${principal.userId ?? null}, ${rule.name}, ${rule.provider}, ${rule.accountId}, ${rule.campaignId},
          ${rule.campaignName}, ${rule.metric}, ${rule.condition}, ${rule.threshold}, ${rule.minimumSpend}, ${rule.timeWindow},
          ${rule.conversionDelayDays}, ${rule.timeZone}, ${rule.recipientIds}::uuid[], ${rule.enabled}, ${rule.currency}) returning id`;
      return { id: row!.id, created: true, summary };
    }
    const restart = conditionChanged || rule.enabled && !existing.enabled;
    if (restart || !rule.enabled) await closeIncident(sql, existing.id, rule.enabled ? 'rule_changed' : 'paused');
    // Clearing the claim makes an evaluation that is already running discard its result.
    await sql`update private.alert_rules set name = ${rule.name}, provider = ${rule.provider}, account_id = ${rule.accountId},
      campaign_id = ${rule.campaignId}, campaign_name = ${rule.campaignName}, metric = ${rule.metric}, condition = ${rule.condition},
      threshold = ${rule.threshold}, minimum_spend = ${rule.minimumSpend}, time_window = ${rule.timeWindow},
      conversion_delay_days = ${rule.conversionDelayDays}, time_zone = ${rule.timeZone}, recipient_ids = ${rule.recipientIds}::uuid[],
      enabled = ${rule.enabled}, currency = ${rule.currency}, updated_at = now(), claim_token = null, claimed_until = null
      ${restart ? sql`, condition_changed_at = now(), next_check_at = now(), status = 'pending', status_detail = null, last_value = null,
        range_start = null, range_end = null, last_checked_at = null, failing_since = null, failure_count = 0, failure_notified_at = null` : sql``}
      where id = ${existing.id} and organization_id = ${principal.organizationId}`;
    return { id: existing.id, created: false, summary };
  });
}

export async function deleteAlert(principal: TenantPrincipal, id: string, scope: PlatformScope = null): Promise<{ summary: string }> {
  return db().begin(async sql => {
    await lockProjectOrganization(principal.organizationId, sql);
    await requireEditor(principal, sql);
    const rule = await findAlert(principal.organizationId, id, scope, sql);
    await sql`delete from private.alert_rules where id = ${id} and organization_id = ${principal.organizationId}`;
    return { summary: `Deleted alert "${rule.name}"` };
  });
}

export async function resolveSchedule(principal: TenantPrincipal, input: ScheduledReportSaveInput, scope: PlatformScope, sql: Sql = db()) {
  const projectId = principal.organizationId;
  const existing = input.schedule_id ? await findSchedule(projectId, input.schedule_id, scope, sql) : null;
  const frequency = input.frequency ?? existing?.frequency;
  if (!frequency) throw invalid('A new scheduled report needs a frequency: daily, weekly or monthly.');
  if (input.weekday !== undefined && frequency !== 'weekly') throw invalid('weekday only applies to weekly reports.');
  if (input.day_of_month !== undefined && frequency !== 'monthly') throw invalid('day_of_month only applies to monthly reports.');
  const provider = input.provider === undefined ? existing?.provider ?? null : input.provider;
  const requested = input.ad_account_id === undefined ? existing?.accountId ?? null : input.ad_account_id;
  if ((provider === null) !== (requested === null)) throw invalid('Set provider and ad_account_id together, or set both to null for every enabled ad account.');
  if (scope && !provider) throw invalid('This connection is limited to some platforms. Choose one provider and ad_account_id.');
  const enabled = input.enabled ?? existing?.enabled ?? true;
  const moved = provider !== (existing?.provider ?? null) || requested !== (existing?.accountId ?? null);
  const account = provider && requested && (moved || enabled && !existing?.enabled)
    ? requireAccount(await availableAccounts(projectId, sql), provider, requested, scope) : null;
  const members = await projectMembers(projectId, sql);
  const schedule: Omit<ReportSchedule, 'id' | 'organizationId'> = {
    frequency, provider, accountId: account?.accountId ?? requested,
    weekday: frequency === 'weekly' ? input.weekday ?? existing?.weekday ?? 1 : null,
    dayOfMonth: frequency === 'monthly' ? input.day_of_month ?? existing?.dayOfMonth ?? 1 : null,
    hour: input.hour ?? existing?.hour ?? 8, timeZone: requireTimeZone(input.time_zone ?? existing?.timeZone ?? 'UTC'),
    recipientIds: resolveRecipients(input.recipients, existing?.recipientIds, principal, members), enabled,
    name: input.name ?? (existing && existing.name !== reportName(existing.frequency) ? existing.name : reportName(frequency)),
  };
  const timingChanged = !existing || (['frequency', 'weekday', 'dayOfMonth', 'hour', 'timeZone'] as const).some(key => existing[key] !== schedule[key]);
  return { existing, schedule, moved, timingChanged, emails: emailsOf(schedule.recipientIds, members), accountName: account?.name ?? schedule.accountId };
}

export async function saveSchedule(principal: TenantPrincipal, input: ScheduledReportSaveInput, scope: PlatformScope = null): Promise<{ id: string; created: boolean; summary: string }> {
  return db().begin(async sql => {
    await lockProjectOrganization(principal.organizationId, sql);
    await requireEditor(principal, sql);
    const { existing, schedule, moved, timingChanged } = await resolveSchedule(principal, input, scope, sql);
    await requireCapacity('scheduled_reports', principal, sql, existing?.id ?? null, schedule.enabled && !existing?.enabled);
    const next = nextRun(schedule, new Date());
    const summary = `${existing ? 'Updated' : 'Created'} scheduled report "${schedule.name}"`;
    if (!existing) {
      const [row] = await sql<Array<{ id: string }>>`insert into private.report_schedules
        (organization_id, created_by, name, frequency, weekday, day_of_month, hour, time_zone, provider, account_id, recipient_ids, enabled, next_run_at)
        values (${principal.organizationId}, ${principal.userId ?? null}, ${schedule.name}, ${schedule.frequency}, ${schedule.weekday},
          ${schedule.dayOfMonth}, ${schedule.hour}, ${schedule.timeZone}, ${schedule.provider}, ${schedule.accountId},
          ${schedule.recipientIds}::uuid[], ${schedule.enabled}, ${next}) returning id`;
      return { id: row!.id, created: true, summary };
    }
    const restart = timingChanged || moved || schedule.enabled && !existing.enabled;
    if (restart || !schedule.enabled) await sql`update private.monitoring_emails set status = 'skipped', detail = 'The schedule was changed or paused.', message = null
      where report_schedule_id = ${existing.id} and status = 'pending'`;
    await sql`update private.report_schedules set name = ${schedule.name}, frequency = ${schedule.frequency}, weekday = ${schedule.weekday},
      day_of_month = ${schedule.dayOfMonth}, hour = ${schedule.hour}, time_zone = ${schedule.timeZone}, provider = ${schedule.provider},
      account_id = ${schedule.accountId}, recipient_ids = ${schedule.recipientIds}::uuid[], enabled = ${schedule.enabled}, updated_at = now(),
      claim_token = null, claimed_until = null
      ${restart ? sql`, next_run_at = ${next}, retry_at = null, attempts = 0, status = 'pending', status_detail = null` : sql``}
      where id = ${existing.id} and organization_id = ${principal.organizationId}`;
    return { id: existing.id, created: false, summary };
  });
}

export async function deleteSchedule(principal: TenantPrincipal, id: string, scope: PlatformScope = null): Promise<{ summary: string }> {
  return db().begin(async sql => {
    await lockProjectOrganization(principal.organizationId, sql);
    await requireEditor(principal, sql);
    const schedule = await findSchedule(principal.organizationId, id, scope, sql);
    await sql`delete from private.report_schedules where id = ${id} and organization_id = ${principal.organizationId}`;
    return { summary: `Deleted scheduled report "${schedule.name}"` };
  });
}

/**
 * Remove one person from the recipients. Everyone may do this for themselves,
 * including viewers and people following the link in an email. The last person
 * leaving pauses the item, because nobody would receive it.
 */
export async function leaveMonitoring(kind: 'alert' | 'report', id: string, userId: string, projectId?: string): Promise<{ name: string; organizationId: string } | undefined> {
  return db().begin(async sql => {
    const table = kind === 'alert' ? sql`private.alert_rules` : sql`private.report_schedules`;
    const [row] = await sql<Array<{ name: string; organizationId: string; paused: boolean; changed: boolean }>>`
      with current as (select id, enabled, recipient_ids from ${table} where id = ${id} and (${projectId ?? null}::uuid is null or organization_id = ${projectId ?? null}::uuid) for update)
      update ${table} item set recipient_ids = array_remove(item.recipient_ids, ${userId}::uuid), updated_at = now(),
        enabled = item.enabled and cardinality(array_remove(item.recipient_ids, ${userId}::uuid)) > 0
      from current where item.id = current.id
      returning item.name, item.organization_id, current.enabled and not item.enabled as paused, ${userId}::uuid = any(current.recipient_ids) as changed`;
    if (!row) return undefined;
    if (row.changed) {
      if (kind === 'alert' && row.paused) await closeIncident(sql, id, 'paused');
      await sql`insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary)
        select ${row.organizationId}, ${userId}, 'settings_updated', 'monitoring', ${kind === 'alert' ? 'alert_unsubscribe' : 'scheduled_report_unsubscribe'}, '*',
          ${`Stopped emails for "${row.name}"${row.paused ? ' and paused it, because it has no recipients left' : ''}`}`;
    }
    return { name: row.name, organizationId: row.organizationId };
  });
}

const iso = (value: Date | null) => value?.toISOString() ?? null;

interface MonitoringList<T> { items: Array<T & { recipientIds: string[] }>; used: number; plan: PlanDefinition; emailReady: boolean }

// The layout already loads the plan and usage. Reuse those request-scoped reads
// and keep the remaining queries in small groups, even on an empty project.
export async function monitoringDashboard(tenant: { organizationId: string; userId: string; role: NonNullable<TenantPrincipal['role']> }) {
  const { organizationId: projectId, userId, role } = tenant;
  const [{ plan }, usage] = await Promise.all([getDashboardEntitlement(projectId), getOrganizationUsage(projectId)]);
  const [members, accounts, canEdit] = await Promise.all([
    projectMembers(projectId), availableAccounts(projectId), canWriteOnPlan(plan, projectId, userId, role),
  ]);
  const [alerts, schedules] = await Promise.all([
    readAlerts(projectId, null, plan, members, usage.alerts),
    readSchedules(projectId, null, plan, members, usage.scheduledReports),
  ]);
  return { alerts, schedules, accounts, members, canEdit };
}

export async function listAlerts(projectId: string, scope: PlatformScope = null): Promise<MonitoringList<AlertView>> {
  const [{ plan }, members, used] = await Promise.all([
    getOrganizationEntitlement(projectId), projectMembers(projectId), enabledCount('alerts', projectId, db()),
  ]);
  return readAlerts(projectId, scope, plan, members, used);
}

async function readAlerts(projectId: string, scope: PlatformScope, plan: PlanDefinition, members: Member[], used: number): Promise<MonitoringList<AlertView>> {
  const sql = db();
  const rows = await sql<Array<AlertRule & { status: AlertView['status']; statusDetail: string | null; lastValue: number | null; rangeStart: string | null; rangeEnd: string | null;
    lastCheckedAt: Date | null; nextCheckAt: Date; openedAt: Date | null; recoveredAt: Date | null }>>`
    select rule.*, rule.range_start::text as range_start, rule.range_end::text as range_end, incident.opened_at,
      (select max(resolved_at) from private.alert_incidents past where past.alert_rule_id = rule.id and past.resolution = 'recovered') as recovered_at
    from private.alert_rules rule
    left join private.alert_incidents incident on incident.alert_rule_id = rule.id and incident.resolved_at is null
    where rule.organization_id = ${projectId} ${scope ? sql`and rule.provider = any(${[...scope]}::text[])` : sql``}
    order by rule.created_at, rule.id`;
  const waiting = plan.maxAlerts !== null && used > plan.maxAlerts
    ? await overPlanLimit('alerts', projectId, plan.maxAlerts) : new Set<string>();
  return { used, plan, emailReady: emailReady(), items: rows.map(row => {
    const recipients = emailsOf(row.recipientIds, members);
    const status = !row.enabled ? 'paused' : waiting.has(row.id) ? 'plan_limit' : !recipients.length ? 'no_recipients' : row.status;
    return {
      id: row.id, name: row.name, provider: row.provider, ad_account_id: row.accountId, campaign_id: row.campaignId, campaign_name: row.campaignName,
      metric: row.metric, condition: row.condition, threshold: row.threshold, currency: row.currency, window: row.timeWindow,
      conversion_delay_days: row.conversionDelayDays, minimum_spend: row.minimumSpend, time_zone: row.timeZone, recipients, enabled: row.enabled,
      status, status_detail: status === row.status ? row.statusDetail : null, last_value: row.lastValue,
      evaluated_range: row.rangeStart && row.rangeEnd ? { start: row.rangeStart, end: row.rangeEnd } : null,
      last_checked_at: iso(row.lastCheckedAt), triggered_since: iso(row.openedAt), last_recovered_at: iso(row.recoveredAt),
      next_check_at: row.enabled && status !== 'plan_limit' ? iso(row.nextCheckAt) : null, recipientIds: row.recipientIds,
    };
  }) };
}

export async function listSchedules(projectId: string, scope: PlatformScope = null): Promise<MonitoringList<ScheduledReportView>> {
  const [{ plan }, members, used] = await Promise.all([
    getOrganizationEntitlement(projectId), projectMembers(projectId), enabledCount('scheduled_reports', projectId, db()),
  ]);
  return readSchedules(projectId, scope, plan, members, used);
}

async function readSchedules(projectId: string, scope: PlatformScope, plan: PlanDefinition, members: Member[], used: number): Promise<MonitoringList<ScheduledReportView>> {
  const sql = db();
  const rows = await sql<Array<ReportSchedule & { status: ScheduledReportView['status']; statusDetail: string | null; lastRunAt: Date | null; nextRunAt: Date }>>`
    select * from private.report_schedules where organization_id = ${projectId}
      ${scope ? sql`and provider = any(${[...scope]}::text[])` : sql``} order by created_at, id`;
  const waiting = plan.maxScheduledReports !== null && used > plan.maxScheduledReports
    ? await overPlanLimit('scheduled_reports', projectId, plan.maxScheduledReports) : new Set<string>();
  return { used, plan, emailReady: emailReady(), items: rows.map(row => {
    const recipients = emailsOf(row.recipientIds, members);
    const status = !row.enabled ? 'paused' : waiting.has(row.id) ? 'plan_limit' : !recipients.length ? 'no_recipients' : row.status;
    return {
      id: row.id, name: row.name, frequency: row.frequency, weekday: row.weekday, day_of_month: row.dayOfMonth, hour: row.hour, time_zone: row.timeZone,
      provider: row.provider, ad_account_id: row.accountId, recipients, enabled: row.enabled, status,
      status_detail: status === row.status ? row.statusDetail : null, last_run_at: iso(row.lastRunAt),
      next_run_at: row.enabled && status !== 'plan_limit' ? iso(row.nextRunAt) : null, recipientIds: row.recipientIds,
    };
  }) };
}

/** Plain-language review lines for the two-step tools. */
export function describeAlertChanges({ rule, emails, accountName }: Awaited<ReturnType<typeof resolveAlert>>, checkEveryHours: number): string[] {
  const unit = isMoney(rule.metric) && !rule.currency ? ' The account currency is unknown, so amounts are compared as the platform reports them.' : '';
  return [
    `${describeCondition(rule)}.${unit}`,
    `${providerLabel(rule.provider)}, ${accountName}, ${rule.campaignId ? `campaign ${rule.campaignName ?? rule.campaignId}` : 'whole account'}.`,
    `Window: ${WINDOW_LABELS[rule.timeWindow]}${rule.conversionDelayDays ? `, skipping the latest ${rule.conversionDelayDays} for late conversions` : ''}, ${rule.timeZone}. Match this to the ad account's time zone.`,
    ...(rule.minimumSpend ? [`Only after spend reaches ${formatTarget('spend', rule.minimumSpend, rule.currency)} in the window.`] : []),
    `Email ${emails.join(', ') || 'nobody'} once when it triggers and once when it recovers.`,
    rule.enabled ? `Checked ${checkEveryHours === 1 ? 'every hour' : `every ${checkEveryHours} hours`}.` : 'Paused.',
  ];
}

export function describeScheduleChanges({ schedule, emails, accountName }: Awaited<ReturnType<typeof resolveSchedule>>): string[] {
  return [
    `${describeSchedule({ ...schedule, time_zone: schedule.timeZone, day_of_month: schedule.dayOfMonth })}.`,
    schedule.provider ? `${providerLabel(schedule.provider)}, ${accountName}.` : 'Every enabled ad account in this project.',
    `Email ${emails.join(', ') || 'nobody'}.`, ...(schedule.enabled ? [] : ['Paused.']),
  ];
}

export { requireCapacity as requireMonitoringCapacity };
