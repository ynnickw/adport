import 'server-only';
import type postgres from 'postgres';
import { activeFreeze, AdportError, BRIEF_LIMITS, canonicalAccountId, dailyBudgetChange, monthProgress, type BriefBudgetView, type BriefFreeze, type BriefGoal, type BriefNoteAddInput, type BriefNoteView, type BriefRulesSaveInput, type BriefSaveInput, type BriefView, type ProjectRules, type WritePreview } from '@adport/core';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { getDashboardEntitlement } from '../billing/usage';
import { canWriteOnPlan } from '../billing/plans';
import { isAdPlatform, providerLabel } from '../connections/providers';
import { emailReady } from '../email/send';
import { formatTarget, isMoney, METRIC_LABELS } from '../monitoring/options';
import { availableAccounts, emailsOf, projectMembers, requireAccount, requireEditor, requireTimeZone, type AvailableAccount, type PlatformScope } from '../monitoring/store';
import { lockProjectOrganization } from '../organizations/member-capacity';
import { requireProjectAdminAccess } from '../repository';
import type { TenantPrincipal } from '../types';
import { budgetPace, dailyTarget, longDate } from './options';

type Sql = postgres.Sql | postgres.TransactionSql;
type Goal = BriefView['goals'][number];
/** The parts of a budget that people set. */
type PlannedAmount = Pick<BriefBudgetView, 'provider' | 'ad_account_id' | 'currency' | 'amount'>;

interface BriefRow {
  revision: number; about: string; guidance: string; timeZone: string; goals: Goal[]; updatedAt: Date | null;
  rulesRevision: number; blockOverBudget: boolean; budgetRecipientIds: string[]; blockedWords: string[]; campaignNamePattern: string | null; freezes: BriefFreeze[];
}
const EMPTY: BriefRow = {
  revision: 0, about: '', guidance: '', timeZone: 'UTC', goals: [], updatedAt: null,
  rulesRevision: 0, blockOverBudget: false, budgetRecipientIds: [], blockedWords: [], campaignNamePattern: null, freezes: [],
};
interface BudgetRow {
  id: string; provider: string | null; accountId: string | null; currency: string; amount: number;
  month: string | null; spent: number | null; dailyAverage: number | null; projected: number | null; checkedAt: Date | null;
  state: 'pending' | 'ok' | 'error' | 'no_accounts'; detail: string | null;
}

const invalid = (message: string) => new AdportError('INVALID_INPUT', message);
const NOTES_SHOWN = 50;

async function readRow(projectId: string, sql: Sql): Promise<BriefRow> {
  const [row] = await sql<BriefRow[]>`select revision, about, guidance, time_zone, goals, updated_at, rules_revision, block_over_budget, budget_recipient_ids,
    blocked_words, campaign_name_pattern, freezes from private.project_briefs where organization_id = ${projectId}`;
  return row ?? EMPTY;
}
const readBudgets = (projectId: string, sql: Sql) => sql<BudgetRow[]>`select id, provider, account_id, currency, amount, month, spent, daily_average, projected, checked_at, state, detail
  from private.project_budgets where organization_id = ${projectId} order by position, provider nulls first, account_id nulls first, currency`;

const inScope = (provider: string | null, scope: PlatformScope) => !scope || provider === null || scope.includes(provider);
const planned = (row: BudgetRow): PlannedAmount => ({ provider: row.provider, ad_account_id: row.accountId, currency: row.currency, amount: row.amount });

/** `total` counts the matches of a search, `any` tells whether the project has notes at all. */
async function readNotes(projectId: string, limit: number, search: string | undefined, sql: Sql): Promise<{ notes: BriefNoteView[]; total: number; any: boolean }> {
  const filter = search ? sql`and note.body ilike ${`%${search.replace(/[\\%_]/g, '\\$&')}%`}` : sql``;
  const rows = await sql<Array<BriefNoteView & { total: number }>>`
    select note.id, note.noted_on::text as date, note.body as text, member.email as author, count(*) over ()::int as total
    from private.brief_notes note left join private.organization_member_directory(${projectId}) member on member.user_id = note.created_by
    where note.organization_id = ${projectId} ${filter} order by note.noted_on desc, note.created_at desc limit ${limit}`;
  const any = rows.length > 0 || search !== undefined && (await sql`select 1 from private.brief_notes where organization_id = ${projectId} limit 1`).length > 0;
  return { notes: rows.map(({ total: _total, ...note }) => note), total: rows[0]?.total ?? 0, any };
}

const briefUrl = (projectId: string) => new URL('/dashboard/brief?' + new URLSearchParams({ projectId }), env().ADPORT_CLOUD_BASE_URL).href;

function budgetView(row: BudgetRow, timeZone: string, now: Date, scope: PlatformScope): BriefBudgetView {
  const progress = monthProgress(now, timeZone), blank = { status_detail: null, spent: null, projected: null, daily_average: null, daily_target: null, checked_at: null };
  const base = { provider: row.provider, ad_account_id: row.accountId, amount: row.amount, currency: row.currency, month: progress.month,
    days_left: Math.ceil(progress.remainingDays), month_elapsed_pct: Math.round(progress.elapsed * 100) };
  // The total would reveal spend on platforms this connection must not see.
  if (scope && row.provider === null) return { ...base, ...blank, status: 'not_visible' };
  if (row.state === 'no_accounts') return { ...base, ...blank, status: 'no_accounts', status_detail: row.detail };
  const current = row.month === progress.month && row.checkedAt !== null;
  const reading = current ? { spent: row.spent!, projected: row.projected!, daily_average: row.dailyAverage!, daily_target: dailyTarget(row.amount, row.spent!, progress), checked_at: row.checkedAt!.toISOString() } : null;
  const status = row.state === 'error' ? 'error' : reading ? budgetPace(row.amount, reading, monthProgress(row.checkedAt!, timeZone).day) : 'pending';
  return { ...base, ...blank, ...reading, status, status_detail: row.detail };
}

export async function readBrief(projectId: string, scope: PlatformScope = null, options: { search?: string; notes?: number; now?: Date } = {}): Promise<BriefView> {
  const sql = db(), now = options.now ?? new Date();
  const [row, budgets, { notes, total, any: hasNotes }, members] = await Promise.all([readRow(projectId, sql), readBudgets(projectId, sql),
    readNotes(projectId, options.notes ?? NOTES_SHOWN, options.search, sql), projectMembers(projectId)]);
  const today = monthProgress(now, row.timeZone).today;
  return {
    configured: Boolean(row.about || row.guidance || row.goals.length || budgets.length || row.blockedWords.length || row.campaignNamePattern || row.freezes.length || hasNotes),
    revision: row.revision, time_zone: row.timeZone, today, about: row.about || null, guidance: row.guidance || null,
    goals: row.goals.filter(goal => inScope(goal.provider, scope)),
    budgets: budgets.filter(budget => inScope(budget.provider, scope)).map(budget => budgetView(budget, row.timeZone, now, scope)),
    rules: {
      revision: row.rulesRevision, block_over_budget: row.blockOverBudget, budget_recipients: emailsOf(row.budgetRecipientIds, members), blocked_words: row.blockedWords,
      campaign_name_pattern: row.campaignNamePattern, freezes: row.freezes, active_freeze: activeFreeze(row.freezes, today) ?? null,
    },
    notes, notes_total: total, dashboard_url: briefUrl(projectId),
  };
}

export async function briefDashboard(tenant: { organizationId: string; userId: string; role: NonNullable<TenantPrincipal['role']> }) {
  const { organizationId: projectId, userId, role } = tenant;
  const [{ plan }, brief] = await Promise.all([getDashboardEntitlement(projectId), readBrief(projectId, null, { notes: BRIEF_LIMITS.notes })]);
  const [members, accounts, canEdit] = await Promise.all([projectMembers(projectId), availableAccounts(projectId), canWriteOnPlan(plan, projectId, userId, role)]);
  return { brief, accounts, members, canEdit, canEditRules: canEdit && (role === 'owner' || role === 'admin'), emailReady: emailReady(), checkEveryHours: budgetCheckHours(plan.alertCheckHours) };
}

/** Spend moves slowly compared with a whole month, so budgets are read less often than alerts. */
export const budgetCheckHours = (alertCheckHours: number) => Math.max(alertCheckHours, 6);

const scopeKey = (item: { provider?: string | null; ad_account_id?: string | null }) =>
  JSON.stringify([item.provider ?? null, item.provider && item.ad_account_id ? canonicalAccountId(item.provider, item.ad_account_id) : null]);

/** Checks a platform and account the caller names. Stored entries stay valid after an account was disabled. */
function resolveTarget(item: { provider?: string | null; ad_account_id?: string | null }, accounts: AvailableAccount[], scope: PlatformScope): { target: { provider: string | null; ad_account_id: string | null }; account: AvailableAccount | null } {
  const provider = item.provider ?? null, id = item.ad_account_id ?? null;
  if (!provider) {
    if (id) throw invalid('Set provider together with ad_account_id.');
    if (scope) throw invalid('This connection is limited to some platforms, so it cannot set values for the whole project. Choose a provider.');
    return { target: { provider: null, ad_account_id: null }, account: null };
  }
  if (id) { const account = requireAccount(accounts, provider, id, scope); return { target: { provider, ad_account_id: account.accountId }, account }; }
  if (!isAdPlatform(provider)) throw invalid(`"${provider}" is not an ad platform.`);
  if (scope && !scope.includes(provider)) throw invalid(`This connection cannot use ${providerLabel(provider)}. Change its platform access first.`);
  return { target: { provider, ad_account_id: null }, account: null };
}

export function targetLabel(item: { provider: string | null; ad_account_id: string | null }, accounts: AvailableAccount[]): string {
  if (!item.provider) return 'All platforms';
  if (!item.ad_account_id) return providerLabel(item.provider);
  const account = accounts.find(candidate => candidate.provider === item.provider && candidate.accountId === item.ad_account_id);
  const label = `${providerLabel(item.provider)}, ${account?.name ?? item.ad_account_id}`;
  const sameName = accounts.some(other => other !== account && other.provider === item.provider && other.name === account?.name);
  return sameName ? `${label} (${item.ad_account_id})` : label;
}
const describeGoal = (goal: Goal, accounts: AvailableAccount[]) =>
  `${METRIC_LABELS[goal.metric]} ${goal.target === 'at_most' ? 'at most' : 'at least'} ${formatTarget(goal.metric, goal.value, goal.currency)}, ${targetLabel(goal, accounts)}`;
const describeFreeze = (freeze: BriefFreeze) => `${freeze.start === freeze.end ? longDate(freeze.start) : `${longDate(freeze.start)} to ${longDate(freeze.end)}`}: ${freeze.reason}`;

/** "+ added" and "- removed" lines, so a reviewer sees what a replaced list really changes. */
function listChanges<T>(label: string, before: readonly T[], after: readonly T[], text: (item: T) => string): string[] {
  const old = new Set(before.map(text)), next = new Set(after.map(text));
  return [...[...next].filter(item => !old.has(item)).map(item => `Add ${label}: ${item}`), ...[...old].filter(item => !next.has(item)).map(item => `Remove ${label}: ${item}`)];
}
const requireUnique = (keys: string[], message: string) => { if (new Set(keys).size !== keys.length) throw invalid(message); };
const requireRevision = (given: number, current: number) => {
  if (given !== current) throw new AdportError('PENDING_MISMATCH', 'The project brief changed since it was read. Read it again and repeat your change on the current version.');
};
const NOTHING = 'This would not change anything.';

export async function resolveBrief(principal: TenantPrincipal, input: BriefSaveInput, scope: PlatformScope, sql: Sql = db()) {
  const row = await readRow(principal.organizationId, sql);
  requireRevision(input.revision, row.revision);
  const changes: string[] = [];
  let goals = row.goals;
  if (input.goals) {
    const accounts = await availableAccounts(principal.organizationId, sql);
    const id = (goal: BriefGoal | Goal) => JSON.stringify([goal.metric, goal.target, scopeKey(goal)]);
    const hidden = row.goals.filter(goal => !inScope(goal.provider, scope)), visible = row.goals.filter(goal => inScope(goal.provider, scope));
    const resolved = input.goals.map((goal): Goal => {
      const same = visible.find(item => id(item) === id(goal));
      const target = same ? { provider: same.provider, ad_account_id: same.ad_account_id } : resolveTarget(goal, accounts, scope).target;
      if (isMoney(goal.metric) && !goal.currency) throw invalid(`A ${METRIC_LABELS[goal.metric]} goal needs a currency.`);
      return { metric: goal.metric, target: goal.target, value: goal.value, currency: isMoney(goal.metric) ? goal.currency! : null, ...target };
    });
    requireUnique(resolved.map(id), 'Two goals set the same metric, direction and account.');
    const kept = (goal: Goal) => resolved.some(item => id(item) === id(goal) && item.value === goal.value && item.currency === goal.currency);
    if (scope && visible.some(goal => !goal.provider && !kept(goal))) {
      throw invalid('This connection is limited to some platforms, so it cannot change or remove goals for the whole project. Send them unchanged, or edit them in the dashboard.');
    }
    goals = [...hidden, ...resolved];
    if (goals.length > BRIEF_LIMITS.goals) throw invalid(`A project can hold ${BRIEF_LIMITS.goals} goals.`);
    changes.push(...listChanges('goal', row.goals, goals, goal => describeGoal(goal, accounts)));
  }
  const next = { about: input.about ?? row.about, guidance: input.guidance ?? row.guidance, goals };
  if (next.about !== row.about) changes.unshift(next.about ? `Background: ${next.about}` : 'Clear the background.');
  if (next.guidance !== row.guidance) changes.push(next.guidance ? `Working instructions: ${next.guidance}` : 'Clear the working instructions.');
  if (!changes.length) throw invalid(NOTHING);
  return { next, changes };
}

export async function saveBrief(principal: TenantPrincipal, input: BriefSaveInput, scope: PlatformScope = null): Promise<{ summary: string }> {
  return db().begin(async sql => {
    await lockProjectOrganization(principal.organizationId, sql);
    await requireEditor(principal, sql);
    const { next } = await resolveBrief(principal, input, scope, sql);
    await sql`insert into private.project_briefs (organization_id, revision, about, guidance, goals, updated_at, updated_by)
      values (${principal.organizationId}, 1, ${next.about}, ${next.guidance}, ${sql.json(next.goals as never)}, now(), ${principal.userId ?? null})
      on conflict (organization_id) do update set revision = project_briefs.revision + 1, about = excluded.about, guidance = excluded.guidance,
        goals = excluded.goals, updated_at = now(), updated_by = excluded.updated_by`;
    return { summary: 'Updated the project brief' };
  });
}

export async function resolveRules(principal: TenantPrincipal, input: BriefRulesSaveInput, scope: PlatformScope, sql: Sql = db()) {
  const projectId = principal.organizationId;
  const [row, stored, accounts, members] = [await readRow(projectId, sql), await readBudgets(projectId, sql), await availableAccounts(projectId, sql), await projectMembers(projectId, sql)];
  requireRevision(input.revision, row.rulesRevision);
  const changes: string[] = [], notices: string[] = [];
  const current = stored.map(planned);
  let budgets = current;
  if (input.budgets) {
    if (current.some(budget => !inScope(budget.provider, scope))) {
      throw invalid('This project has budgets for platforms this connection cannot use. Change its budgets in the dashboard, or with a connection to every platform.');
    }
    const id = (budget: { provider?: string | null; ad_account_id?: string | null; currency: string }) => `${scopeKey(budget)} ${budget.currency}`;
    budgets = input.budgets.map(budget => {
      const same = current.find(item => id(item) === id(budget));
      if (same) return { ...same, amount: budget.amount };
      const { target, account } = resolveTarget(budget, accounts, scope);
      if (account?.currency && /^[A-Z]{3}$/.test(account.currency) && account.currency !== budget.currency) throw invalid(`${account.name} reports in ${account.currency}, so its budget must use ${account.currency}.`);
      return { ...target, currency: budget.currency, amount: budget.amount };
    });
    const kept = (budget: PlannedAmount) => budgets.some(item => id(item) === id(budget) && item.amount === budget.amount);
    if (scope && current.some(budget => !budget.provider && !kept(budget))) {
      throw invalid('This connection is limited to some platforms, so it cannot change or remove the budget for the whole project. Send it unchanged, or edit it in the dashboard.');
    }
    requireUnique(budgets.map(id), 'Two budgets cover the same platform or account in the same currency.');
    const label = (budget: PlannedAmount) => `${targetLabel(budget, accounts)}: ${formatTarget('spend', budget.amount, budget.currency)}`;
    for (const budget of budgets) {
      const before = current.find(item => id(item) === id(budget));
      if (!before) changes.push(`Add monthly budget for ${label(budget)}`);
      else if (before.amount !== budget.amount) changes.push(`Change monthly budget for ${targetLabel(budget, accounts)}: ${formatTarget('spend', before.amount, budget.currency)} → ${formatTarget('spend', budget.amount, budget.currency)}`);
    }
    for (const budget of current) if (!budgets.some(item => id(item) === id(budget))) changes.push(`Remove monthly budget for ${label(budget)}`);
  }
  let recipientIds = row.budgetRecipientIds.filter(id => members.some(member => member.userId === id));
  if (input.budget_recipients) {
    const before = recipientIds;
    recipientIds = [...new Set(input.budget_recipients.map(email => {
      const member = members.find(item => item.email.toLowerCase() === email.trim().toLowerCase());
      if (!member) throw invalid(`${email} is not a member of this project. Invite them first, or choose a current member.`);
      return member.userId;
    }))];
    changes.push(...listChanges('budget email recipient', emailsOf(before, members), emailsOf(recipientIds, members), email => email));
  }
  const blockOverBudget = input.block_over_budget ?? row.blockOverBudget;
  if (blockOverBudget !== row.blockOverBudget) changes.push(blockOverBudget ? 'Block budget increases that would exceed a monthly budget.' : 'Only warn when a budget increase would exceed a monthly budget.');
  const blockedWords = input.blocked_words ? [...new Map(input.blocked_words.map(word => [word.toLowerCase(), word])).values()] : row.blockedWords;
  changes.push(...listChanges('blocked word', row.blockedWords, blockedWords, word => word));
  const campaignNamePattern = input.campaign_name_pattern === undefined ? row.campaignNamePattern : input.campaign_name_pattern;
  if (campaignNamePattern !== row.campaignNamePattern) changes.push(campaignNamePattern ? `New campaign names must match "${campaignNamePattern}".` : 'Allow any campaign name.');
  const freezes = input.freezes ? [...input.freezes].sort((a, b) => a.start.localeCompare(b.start)) : row.freezes;
  for (const freeze of freezes) if (freeze.start > freeze.end) throw invalid(`The freeze "${freeze.reason}" ends before it starts.`);
  changes.push(...listChanges('change freeze', row.freezes, freezes, describeFreeze));
  // It moves the first and last hours of months and freezes, so it needs the same approval as they do.
  const timeZone = input.time_zone === undefined ? row.timeZone : requireTimeZone(input.time_zone);
  if (timeZone !== row.timeZone) changes.push(`Time zone: ${row.timeZone} → ${timeZone}`);
  if (!changes.length) throw invalid(NOTHING);
  if (budgets.length && !recipientIds.length) notices.push('Nobody gets an email when a budget is off pace. Set budget_recipients to change that.');
  const next = { budgets, recipientIds, blockOverBudget, blockedWords, campaignNamePattern, freezes, timeZone };
  return { row, current, next, changes, notices };
}

export async function saveRules(principal: TenantPrincipal, input: BriefRulesSaveInput, scope: PlatformScope = null): Promise<{ summary: string; budgetsChanged: boolean }> {
  return db().begin(async sql => {
    const projectId = principal.organizationId;
    await lockProjectOrganization(projectId, sql);
    // These rules bind everyone, so an editor must not be able to lift them.
    await requireProjectAdminAccess(principal.userId, projectId, sql);
    const { row, next } = await resolveRules(principal, input, scope, sql);
    await sql`insert into private.project_briefs (organization_id, rules_revision, block_over_budget, budget_recipient_ids, blocked_words, campaign_name_pattern, freezes, time_zone, rules_updated_at, rules_updated_by)
      values (${projectId}, 1, ${next.blockOverBudget}, ${next.recipientIds}::uuid[], ${next.blockedWords}::text[], ${next.campaignNamePattern}, ${sql.json(next.freezes)}, ${next.timeZone}, now(), ${principal.userId!})
      on conflict (organization_id) do update set rules_revision = project_briefs.rules_revision + 1, block_over_budget = excluded.block_over_budget,
        budget_recipient_ids = excluded.budget_recipient_ids, blocked_words = excluded.blocked_words, campaign_name_pattern = excluded.campaign_name_pattern,
        freezes = excluded.freezes, time_zone = excluded.time_zone, rules_updated_at = now(), rules_updated_by = excluded.rules_updated_by`;
    let budgetsChanged = false;
    if (next.timeZone !== row.timeZone) {
      await sql`delete from private.budget_readings where organization_id = ${projectId}`;
      const moved = await sql`update private.project_budgets set next_check_at = now(), claim_token = null, claimed_until = null where organization_id = ${projectId}`;
      budgetsChanged = moved.count > 0;
    }
    if (input.budgets) {
      const kept: string[] = [];
      for (const [position, budget] of next.budgets.entries()) {
        // A new amount is judged again at once. The spend reading stays valid.
        const [row] = await sql<Array<{ id: string; due: boolean }>>`insert into private.project_budgets as budget (organization_id, provider, account_id, currency, amount, position)
          values (${projectId}, ${budget.provider}, ${budget.ad_account_id}, ${budget.currency}, ${budget.amount}, ${position})
          on conflict (organization_id, provider, account_id, currency) do update set position = excluded.position, amount = excluded.amount,
            next_check_at = case when budget.amount = excluded.amount then budget.next_check_at else now() end,
            claim_token = case when budget.amount = excluded.amount then budget.claim_token end,
            claimed_until = case when budget.amount = excluded.amount then budget.claimed_until end
          returning id, next_check_at <= now() as due`;
        kept.push(row!.id); budgetsChanged ||= row!.due;
      }
      await sql`delete from private.project_budgets where organization_id = ${projectId} and not (id = any(${kept}::uuid[]))`;
    }
    return { summary: 'Updated the monthly budgets and rules', budgetsChanged };
  });
}

export async function addNote(principal: TenantPrincipal, input: BriefNoteAddInput): Promise<{ id: string; summary: string }> {
  return db().begin(async sql => {
    await lockProjectOrganization(principal.organizationId, sql);
    await requireEditor(principal, sql);
    const [stored] = await sql<Array<{ count: number }>>`select count(*)::int as count from private.brief_notes where organization_id = ${principal.organizationId}`;
    if (stored!.count >= BRIEF_LIMITS.notes) throw invalid(`A project can hold ${BRIEF_LIMITS.notes} notes. Delete some you no longer need first.`);
    const date = input.date ?? monthProgress(new Date(), (await readRow(principal.organizationId, sql)).timeZone).today;
    const [note] = await sql<Array<{ id: string }>>`insert into private.brief_notes (organization_id, created_by, noted_on, body)
      values (${principal.organizationId}, ${principal.userId ?? null}, ${date}, ${input.text}) returning id`;
    return { id: note!.id, summary: 'Added a project note' };
  });
}

export async function findNote(projectId: string, id: string, sql: Sql = db()): Promise<{ text: string }> {
  const [note] = await sql<Array<{ text: string }>>`select body as text from private.brief_notes where id = ${id} and organization_id = ${projectId}`;
  if (!note) throw invalid('Note not found in this project.');
  return note;
}

export async function deleteNote(principal: TenantPrincipal, id: string): Promise<{ summary: string }> {
  return db().begin(async sql => {
    await lockProjectOrganization(principal.organizationId, sql);
    await requireEditor(principal, sql);
    await findNote(principal.organizationId, id, sql);
    await sql`delete from private.brief_notes where id = ${id} and organization_id = ${principal.organizationId}`;
    return { summary: 'Deleted a project note' };
  });
}

/** Makes every budget due now. A check that already runs keeps its claim. */
export async function scheduleBudgetCheck(projectId: string): Promise<void> {
  await db()`update private.project_budgets set next_check_at = now() where organization_id = ${projectId}`;
}

/** Everyone may leave for themselves, also from the link in an email. */
export async function leaveBudgetEmails(projectId: string, userId: string): Promise<{ name: string; organizationId: string } | undefined> {
  const [brief] = await db()`select 1 from private.project_briefs where organization_id = ${projectId}`;
  if (!brief) return undefined;
  return db().begin(async sql => {
    // Saving the rules rewrites the whole list, so it must not run at the same time.
    await lockProjectOrganization(projectId, sql);
    const [row] = await sql<Array<{ subscribed: boolean }>>`select ${userId}::uuid = any(budget_recipient_ids) as subscribed
      from private.project_briefs where organization_id = ${projectId} for update`;
    if (!row) return undefined;
    if (row.subscribed) {
      await sql`update private.project_briefs set budget_recipient_ids = array_remove(budget_recipient_ids, ${userId}::uuid), rules_revision = rules_revision + 1 where organization_id = ${projectId}`;
      await sql`insert into public.audit_events (organization_id, actor_user_id, event, provider, tool, account_id, summary)
        values (${projectId}, ${userId}, 'settings_updated', 'brief', 'budget_unsubscribe', '*', 'Stopped emails about monthly budgets')`;
    }
    return { name: 'Monthly budgets', organizationId: projectId };
  });
}

type Deltas = WritePreview['budgetDeltas'];
/** How long an apply that never reported back still counts. No apply runs longer. */
const IN_FLIGHT = '15 minutes';

/**
 * Budget changes that went live in the last week, and increases that are being
 * applied right now. An apply that asks for itself counts only what started before it.
 */
async function recentBudgetChanges(projectId: string, startedBy: string | undefined, sql: Sql) {
  return sql<Array<{ provider: string; accountId: string; at: Date; deltas: Deltas; running: boolean }>>`
    with running as (
      select started.pending_id, started.created_at, started.details->'budgets' as budgets from public.audit_events started
      where started.organization_id = ${projectId} and started.event = 'note' and started.created_at > now() - ${IN_FLIGHT}::interval and started.details ? 'budgets'
        and (${startedBy ?? null}::uuid is null or started.id < (select min(own.id) from public.audit_events own
          where own.organization_id = ${projectId} and own.pending_id = ${startedBy ?? null}::uuid and own.details ? 'budgets'))
        and not exists (select 1 from public.audit_events ended where ended.pending_id = started.pending_id and ended.organization_id = started.organization_id
          and ended.id > started.id and not coalesce(ended.details ? 'change', false))
    )
    select provider, account_id, created_at as at, details->'budgetDeltas' as deltas, false as running from public.audit_events
      where organization_id = ${projectId} and event = 'applied' and created_at > now() - interval '7 days' and details ? 'budgetDeltas'
        and (pending_id is null or pending_id not in (select pending_id from running))
    union all
    select item->>'provider', item->>'accountId', running.created_at, item->'budgetDeltas', true from running, jsonb_array_elements(running.budgets) item`;
}

/** What every ad change is checked against. Null when the project has set nothing. */
export async function projectRules(projectId: string, { visible = null, startedBy }: { visible?: PlatformScope; startedBy?: string } = {}): Promise<ProjectRules | null> {
  const sql = db();
  const [row, budgets] = await Promise.all([readRow(projectId, sql), readBudgets(projectId, sql)]);
  if (!budgets.length && !row.blockedWords.length && !row.campaignNamePattern && !row.freezes.length) return null;
  const [accounts, recent] = budgets.length ? await Promise.all([availableAccounts(projectId), recentBudgetChanges(projectId, startedBy, sql)]) : [[], []];
  const currencyOf = (provider: string, accountId: string) =>
    accounts.find(account => account.provider === provider && canonicalAccountId(provider, account.accountId) === canonicalAccountId(provider, accountId))?.currency ?? null;
  return {
    timeZone: row.timeZone, blockedWords: row.blockedWords, campaignNamePattern: row.campaignNamePattern, freezes: row.freezes, blockOverBudget: row.blockOverBudget, currencyOf,
    budgets: budgets.map(budget => ({
      label: `${targetLabel({ provider: budget.provider, ad_account_id: budget.accountId }, accounts)} (${budget.currency})`,
      provider: budget.provider, accountId: budget.accountId, currency: budget.currency, amount: budget.amount,
      spent: budget.state === 'no_accounts' ? null : budget.spent, projected: budget.projected, checkedAt: budget.checkedAt,
      hidden: budget.provider === null ? visible !== null : !inScope(budget.provider, visible),
    })),
    recentChanges: recent.map(({ provider, accountId, at, deltas, running }) => {
      const daily = dailyBudgetChange(deltas);
      // A decrease only makes room once it is live.
      return { provider, accountId, at, currency: deltas.find(delta => delta.currency)?.currency ?? currencyOf(provider, accountId), daily: running ? Math.max(0, daily) : daily };
    }),
  };
}

// Use the latest scheduled reading. Never add project and account targets together.
export async function projectBudgetSummary(projectId: string) {
  const rows = await db()<Array<BudgetRow & { timeZone: string }>>`
    select b.id, b.provider, b.account_id, b.currency, b.amount, b.month, b.spent, b.daily_average,
      b.projected, b.checked_at, b.state, b.detail, p.time_zone
    from private.project_budgets b join private.project_briefs p using (organization_id)
    where b.organization_id = ${projectId} and b.provider is null and b.account_id is null
    order by b.position, b.currency`;
  const now = new Date();
  return rows.map(row => budgetView(row, row.timeZone, now, null))
    .filter(row => row.spent !== null && row.status !== 'error' && row.amount > 0);
}
