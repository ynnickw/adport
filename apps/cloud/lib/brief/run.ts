import 'server-only';
import { randomUUID } from 'node:crypto';
import { canonicalAccountId, monthProgress, type DateRange, type MonthProgress } from '@adport/core';
import { db } from '@/lib/db';
import { getOrganizationEntitlement } from '../billing/plans';
import { manageUrl, unsubscribeUrl } from '../monitoring/links';
import { budgetFailingMessage, budgetMessage } from '../monitoring/messages';
import { enqueueEmail } from '../monitoring/outbox';
import { classify, CONCURRENCY, PROJECT_BUDGET_MS, projectContext, projectReader, ReadFailure, type ProjectContext, type Reader } from '../monitoring/reader';
import { alertRange, nextCheck } from '../monitoring/rules';
import { findAccount, type AvailableAccount } from '../monitoring/store';
import { budgetPace } from './options';
import { budgetCheckHours, targetLabel } from './store';

interface ClaimedBudget { id: string; organizationId: string; provider: string | null; accountId: string | null; currency: string }
export interface BudgetResult { checked: number; failed: number; deferred: number }
const isCurrency = (value: string | null | undefined): value is string => /^[A-Z]{3}$/.test(value ?? '');

/** Claim every due budget of one project, so budgets that share accounts also share their reads. */
async function claimBudgets(token: string, projectId?: string): Promise<ClaimedBudget[]> {
  return db().begin(async sql => {
    await sql`select pg_advisory_xact_lock(hashtextextended('adport:monitoring:claim-budgets', 0))`;
    return sql<ClaimedBudget[]>`
      with target as (
        select budget.organization_id from private.project_budgets budget
        join public.organizations project on project.id = budget.organization_id and project.archived_at is null
        where budget.next_check_at <= now() and (budget.claimed_until is null or budget.claimed_until < now())
          and (${projectId ?? null}::uuid is null or budget.organization_id = ${projectId ?? null}::uuid)
        order by budget.next_check_at, budget.id limit 1 for update of budget skip locked
      ), due as (
        select budget.id from private.project_budgets budget where budget.organization_id = (select organization_id from target)
          and budget.next_check_at <= now() and (budget.claimed_until is null or budget.claimed_until < now())
        for update skip locked
      )
      update private.project_budgets budget set claim_token = ${token}, claimed_until = now() + interval '10 minutes' from due where budget.id = due.id
      returning budget.id, budget.organization_id, budget.provider, budget.account_id, budget.currency`;
  });
}

interface AccountSpend { month: number; week: number; currency: string | null }
/** Spend read by an unfinished check stays usable for this long. */
const READING_MS = 3 * 3_600_000;
const readingKey = (item: { provider: string; accountId: string }) => JSON.stringify([item.provider, canonicalAccountId(item.provider, item.accountId)]);

/** What an earlier check already read this month before it ran out of time. */
async function storedReadings(projectId: string, month: string, now: Date) {
  const rows = await db()<Array<{ provider: string; accountId: string; spent: number; week: number; currency: string | null; readAt: Date }>>`
    select provider, account_id, spent, week, currency, read_at from private.budget_readings
    where organization_id = ${projectId} and month = ${month} and read_at > ${new Date(now.getTime() - READING_MS)}`;
  return new Map(rows.map(row => [readingKey(row), row]));
}

/** Spend of one account this month and in the last seven complete days. */
async function readSpend(reader: Reader, account: AvailableAccount, ranges: { month: DateRange; week: DateRange }): Promise<AccountSpend> {
  const read = async (dateRange: DateRange) => {
    const report = await reader(account.provider, { accountId: account.accountId, level: 'account', metrics: ['spend'], dateRange });
    if (report.truncated) throw new ReadFailure('The account has more data than one check can read, so the total would be incomplete.', 'temporary');
    const target = canonicalAccountId(account.provider, account.accountId);
    const rows = report.rows.filter(row => canonicalAccountId(row.provider, row.accountId) === target);
    // No rows means no activity. A row without spend means the platform did not say.
    if (rows.some(row => typeof row.metrics.spend !== 'number')) throw new ReadFailure('The platform did not report spend.', 'temporary');
    return { spend: rows.reduce((sum, row) => sum + row.metrics.spend!, 0), currencies: rows.flatMap(row => isCurrency(row.currency) ? [row.currency] : []) };
  };
  const month = await read(ranges.month), week = await read(ranges.week);
  const currencies = new Set([...month.currencies, ...week.currencies]);
  if (currencies.size > 1) throw new ReadFailure('The platform reported more than one currency. Amounts in different currencies cannot be added.', 'temporary');
  const currency = [...currencies][0] ?? (isCurrency(account.currency) ? account.currency : null);
  if (!currency && month.spend + week.spend > 0) throw new ReadFailure('The platform did not report the currency of this account.', 'temporary');
  return { month: month.spend, week: week.spend, currency };
}

type Outcome = { state: 'ok'; spent: number; dailyAverage: number; projected: number; detail: string | null }
  | { state: 'error' | 'no_accounts'; detail: string };

/** Adds up the accounts of a budget. One unreadable account makes the total unknown, never lower. */
export function totalSpend(accounts: AvailableAccount[], currency: string, spend: ReadonlyMap<AvailableAccount, AccountSpend | ReadFailure>, progress: Pick<MonthProgress, 'remainingDays'>): Outcome {
  if (!accounts.length) return { state: 'no_accounts', detail: 'No enabled ad account matches this budget.' };
  const failed: Array<{ account: AvailableAccount; reason: string }> = [], counted: AccountSpend[] = [], other: AvailableAccount[] = [];
  let unread = false;
  for (const account of accounts) {
    const result = spend.get(account);
    const reported = result instanceof ReadFailure ? null : result?.currency;
    if ((reported ?? (isCurrency(account.currency) ? account.currency : currency)) !== currency) other.push(account);
    else if (result instanceof ReadFailure) failed.push({ account, reason: result.message });
    else if (result) counted.push(result);
    else unread = true;
  }
  if (failed.length) {
    const first = failed[0]!;
    return { state: 'error', detail: accounts.length === 1 ? first.reason : `${failed.length} of ${accounts.length} accounts could not be read. ${first.account.name}: ${first.reason}` };
  }
  if (unread) return { state: 'error', detail: 'There was not enough time to read every account.' };
  if (!counted.length) return { state: 'no_accounts', detail: `No enabled ad account reports in ${currency}.` };
  const spent = counted.reduce((sum, item) => sum + item.month, 0), dailyAverage = counted.reduce((sum, item) => sum + item.week, 0) / 7;
  return { state: 'ok', spent, dailyAverage, projected: spent + dailyAverage * progress.remainingDays,
    detail: other.length ? `${other.length} ${other.length === 1 ? 'account in another currency is' : 'accounts in other currencies are'} not included.` : null };
}

/** Store the reading and its emails together, so a crash can neither lose nor repeat a notice. */
async function recordBudget(budget: ClaimedBudget, token: string, outcome: Outcome, input: {
  project: ProjectContext; accounts: AvailableAccount[]; progress: MonthProgress; timeZone: string; checkEveryHours: number; now: Date; readAt?: Date;
}): Promise<void> {
  const { project, progress, now } = input;
  await db().begin(async sql => {
    // Any edit clears the claim, so a result for an outdated budget is dropped here.
    const [current] = await sql<Array<{ amount: number; failureCount: number; recipientIds: string[] }>>`
      select budget.amount, budget.failure_count, brief.budget_recipient_ids as recipient_ids from private.project_budgets budget
      join private.project_briefs brief on brief.organization_id = budget.organization_id
      where budget.id = ${budget.id} and budget.claim_token = ${token} for update of budget`;
    if (!current) return;
    if (outcome.state !== 'ok') {
      const failed = outcome.state === 'error';
      await sql`update private.project_budgets set state = ${outcome.state}, detail = ${outcome.detail.slice(0, 500)}, failure_count = ${failed ? current.failureCount + 1 : 0},
        failing_since = ${failed ? sql`coalesce(failing_since, ${now})` : null}, next_check_at = ${nextCheck(now, input.checkEveryHours, failed ? current.failureCount + 1 : 0)},
        claim_token = null, claimed_until = null where id = ${budget.id}`;
      return;
    }
    await sql`update private.project_budgets set state = 'ok', detail = ${outcome.detail}, month = ${progress.month}, spent = ${outcome.spent}, daily_average = ${outcome.dailyAverage},
      projected = ${outcome.projected}, checked_at = ${input.readAt ?? now}, failure_count = 0, failing_since = null, next_check_at = ${nextCheck(now, input.checkEveryHours)},
      claim_token = null, claimed_until = null where id = ${budget.id}`;
    const pace = budgetPace(current.amount, outcome, progress.day);
    if (pace === 'on_track' || !project.emailReady) return;
    for (const userId of current.recipientIds.filter(id => project.memberIds.has(id))) await enqueueEmail(sql, {
      organizationId: project.id, userId, projectBudgetId: budget.id, kind: `budget_${pace}`,
      // Once per month and amount. A pace that moves around the limit does not send more.
      dedupeKey: `budget_${pace}:${budget.id}:${progress.month}:${current.amount}:${userId}`,
      accounts: input.accounts.map(({ provider, accountId }) => ({ provider, accountId })),
      message: budgetMessage(pace, {
        projectName: project.name, provider: budget.provider, target: targetLabel({ provider: budget.provider, ad_account_id: budget.accountId }, input.accounts),
        amount: current.amount, currency: budget.currency, ...outcome, progress, timeZone: input.timeZone,
        links: { manage: manageUrl(project.id, 'budget', project.id), unsubscribe: unsubscribeUrl('budget', project.id, userId) },
      }),
    });
  });
}

/** One email per interruption once budgets could not be checked for a day. */
async function notifyFailingBudgets(project: ProjectContext): Promise<void> {
  await db().begin(async sql => {
    const rows = await sql<Array<{ provider: string | null; accountId: string | null; detail: string | null; since: Date; recipientIds: string[] }>>`
      select budget.provider, budget.account_id, budget.detail, budget.failing_since as since, brief.budget_recipient_ids as recipient_ids from private.project_budgets budget
      join private.project_briefs brief on brief.organization_id = budget.organization_id
      where budget.organization_id = ${project.id} and budget.state = 'error' and budget.failing_since < now() - interval '24 hours' order by budget.failing_since`;
    if (!rows.length) return;
    for (const userId of rows[0]!.recipientIds.filter(id => project.memberIds.has(id))) await enqueueEmail(sql, {
      organizationId: project.id, userId, kind: 'budget_failing', dedupeKey: `budget_failing:${project.id}:${rows[0]!.since.toISOString()}:${userId}`, accounts: [],
      message: budgetFailingMessage({
        projectName: project.name, reason: rows[0]!.detail ?? 'The platform could not be read.',
        budgets: rows.map(row => targetLabel({ provider: row.provider, ad_account_id: row.accountId }, project.accounts)),
        links: { manage: manageUrl(project.id, 'budget', project.id), unsubscribe: unsubscribeUrl('budget', project.id, userId) },
      }),
    });
  });
}

async function checkProject(token: string, budgets: ClaimedBudget[], runDeadline: number, result: BudgetResult): Promise<void> {
  const deadline = Math.min(runDeadline, Date.now() + PROJECT_BUDGET_MS), projectId = budgets[0]!.organizationId, now = new Date();
  const [project, { plan }, [brief]] = await Promise.all([projectContext(projectId), getOrganizationEntitlement(projectId),
    db()<Array<{ timeZone: string }>>`select time_zone from private.project_briefs where organization_id = ${projectId}`]);
  const timeZone = brief?.timeZone ?? 'UTC', progress = monthProgress(now, timeZone);
  const ranges = { month: { start: progress.start, end: progress.today }, week: alertRange('7_days', 0, now, timeZone) };
  const covered = new Map(budgets.map(budget => [budget, budget.accountId === null
    ? project.accounts.filter(account => budget.provider === null || account.provider === budget.provider)
    : [findAccount(project.accounts, budget.provider!, budget.accountId)].filter(account => account !== undefined)]));
  // An account known to use another currency never counts, so it is not read either.
  const currencies = new Set(budgets.map(budget => budget.currency));
  const wanted = [...new Set([...covered.values()].flat())].filter(account => !isCurrency(account.currency) || currencies.has(account.currency));
  const stored = await storedReadings(projectId, progress.month, now), readAt = new Map<AvailableAccount, Date>();
  const spend = new Map<AvailableAccount, AccountSpend | ReadFailure>(), blocked = new Map<string, ReadFailure>();
  for (const account of wanted) {
    const reading = stored.get(readingKey(account));
    if (reading) { spend.set(account, { month: reading.spent, week: reading.week, currency: reading.currency }); readAt.set(account, reading.readAt); }
  }
  const queue = wanted.filter(account => !spend.has(account));
  let reader: Reader | undefined, setupFailure: ReadFailure | undefined;
  if (queue.length) try { reader = await projectReader(projectId); } catch (error) { setupFailure = classify(error, queue[0]!.provider); }
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let account = queue.shift(); account; account = queue.shift()) {
      try {
        const stopped = setupFailure ?? blocked.get(account.provider);
        if (stopped) throw stopped;
        if (Date.now() > deadline) continue;
        spend.set(account, await readSpend(reader!, account, ranges));
      } catch (error) {
        const failure = classify(error, account.provider);
        if (failure.stopsPlatform) blocked.set(account.provider, blocked.get(account.provider) ?? failure);
        spend.set(account, failure);
      }
    }
  }));
  const fresh = wanted.filter(account => !readAt.has(account) && spend.has(account) && !(spend.get(account) instanceof ReadFailure));
  if (wanted.some(account => !spend.has(account))) {
    if (fresh.length) await db()`insert into private.budget_readings ${db()(fresh.map(account => {
      const { month, week, currency } = spend.get(account) as AccountSpend;
      return { organizationId: projectId, provider: account.provider, accountId: account.accountId, month: progress.month, spent: month, week, currency, readAt: now };
    }))} on conflict (organization_id, provider, account_id) do update set month = excluded.month, spent = excluded.spent, week = excluded.week, currency = excluded.currency, read_at = excluded.read_at`;
  } else if (stored.size) await db()`delete from private.budget_readings where organization_id = ${projectId}`;
  for (const [budget, accounts] of covered) {
    const relevant = accounts.filter(account => !isCurrency(account.currency) || account.currency === budget.currency);
    // One account that cannot be read decides the outcome. Otherwise continue with the rest, in this run if there is time.
    if (relevant.some(account => !spend.has(account)) && !relevant.some(account => spend.get(account) instanceof ReadFailure)) {
      await db()`update private.project_budgets set claim_token = null, claimed_until = null, next_check_at = now() + ${fresh.length ? '0' : '5 minutes'}::interval where id = ${budget.id} and claim_token = ${token}`;
      result.deferred++; continue;
    }
    const outcome = totalSpend(accounts, budget.currency, spend, progress);
    await recordBudget(budget, token, outcome, { project, accounts, progress, timeZone, checkEveryHours: budgetCheckHours(plan.alertCheckHours), now,
      readAt: relevant.reduce((oldest, account) => { const at = readAt.get(account); return at && at < oldest ? at : oldest; }, now) });
    if (outcome.state === 'error') result.failed++; else result.checked++;
  }
  if (project.emailReady) await notifyFailingBudgets(project);
}

/** Claims the due budgets of one project and returns their check. Undefined when nothing is due. */
export async function claimBudgetCheck(deadline: number, result: BudgetResult, projectId?: string): Promise<(() => Promise<void>) | undefined> {
  const token = randomUUID(), budgets = await claimBudgets(token, projectId);
  return budgets.length ? () => checkProject(token, budgets, deadline, result) : undefined;
}

export async function refreshBudgets(projectId: string): Promise<BudgetResult> {
  const result: BudgetResult = { checked: 0, failed: 0, deferred: 0 };
  const check = await claimBudgetCheck(Date.now() + 60_000, result, projectId);
  await check?.();
  return result;
}
